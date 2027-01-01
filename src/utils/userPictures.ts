import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import { Logger } from "../logger";
import { CacheManager } from "./cache-manager";
import { httpStatusOf } from "./concurrency";
import { getImage } from "./httpUtils";

/**
 * Pictures of the users of the git provider and of the ticketing provider, shown instead of their
 * initials.
 *
 * A panel draws the initials first, then asks for the pictures (s/avatarUtils): nothing waits for
 * them, and a picture that is missing, refused, too big or not an image leaves the initials there.
 * They are downloaded here and not by the page, because some servers want the connection of the
 * provider, then kept on disk: a person is downloaded once a week, whatever the number of panels.
 */

/** Where a person comes from: a name of the git provider says nothing about the ticketing tool */
export type UserPictureSource = "git" | "ticket";

export interface UserPictureRequest {
  /** Chosen by the page, given back with the picture */
  key: string;
  name: string;
  /** Another name of the same person, that the panels without address may know (GitLab) */
  otherName?: string;
  /** Not known by every panel: the DORA metrics only have names */
  url?: string;
  source: UserPictureSource;
}

/** Data URI of the picture of each key. A key without picture is left out. */
export type UserPictures = Record<string, string>;

/** The provider a picture may have to be asked with */
export interface UserPictureProvider {
  getPictureHeaders(url: string): Promise<Record<string, string>>;
}

export interface UserPictureContext {
  /** Host of the repository: the names learned on a host are only used for that host */
  host: string;
  providers: Partial<Record<UserPictureSource, UserPictureProvider | null>>;
}

interface StoredPicture {
  at: number;
  /** null: the server said there is no picture */
  picture: string | null;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const PICTURE_TTL_MS = 7 * DAY_MS;
const NO_PICTURE_TTL_MS = DAY_MS;
const UNUSED_FILE_TTL_MS = 60 * DAY_MS;
const FAILURE_PAUSE_MS = 10 * 60 * 1000;
const DOWNLOAD_TIMEOUT_MS = 10000;
const MAX_PICTURE_BYTES = 512 * 1024;
const MAX_PEOPLE_PER_REQUEST = 500;
const DOWNLOADS_AT_ONCE = 8;
// Twice the size of an avatar, for the high density screens
const PICTURE_SIZE = "64";
const SIGNATURE_PARAMS = ["jwt", "token"];
const PICTURE_TYPE =
  /^image\/(png|jpeg|jpg|gif|webp|avif|svg\+xml|x-icon|bmp)$/;
const PICTURE_DATA_URI = /^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+$/i;

let storageDir: string | null = null;
let cleaned = false;
const memory = new Map<string, StoredPicture>();
const running = new Map<string, Promise<string | null>>();
const pausedUntil = new Map<string, number>();

/** Folder of the pictures. Without it they are only kept in memory. */
export function initUserPictures(storageDirPath: string | null): void {
  storageDir = storageDirPath
    ? path.join(storageDirPath, "user-pictures")
    : null;
  cleaned = false;
  memory.clear();
  running.clear();
  pausedUntil.clear();
}

/**
 * Finds the pictures of people, and gives them to `send` as they come: the known ones at once, then
 * each batch of downloads. Never throws: a person without picture is just never sent.
 */
export async function resolveUserPictures(
  requests: unknown,
  context: UserPictureContext,
  send: (pictures: UserPictures) => void,
): Promise<void> {
  try {
    const people = sanitizeRequests(requests);
    const urls = await completeUrls(people, context.host);
    const known: UserPictures = {};
    const toDownload: { person: UserPictureRequest; url: string }[] = [];
    for (const person of people) {
      const url = urls.get(person);
      if (!url) {
        continue;
      }
      if (PICTURE_DATA_URI.test(url)) {
        known[person.key] = url;
        continue;
      }
      const stored = await readStored(url);
      if (stored?.picture) {
        known[person.key] = stored.picture;
      }
      // An old picture is still shown: the new one is for the next time
      if (!stored || isExpired(stored)) {
        toDownload.push({ person, url });
      }
    }
    if (Object.keys(known).length > 0) {
      send(known);
    }
    for (let i = 0; i < toDownload.length; i += DOWNLOADS_AT_ONCE) {
      const batch = toDownload.slice(i, i + DOWNLOADS_AT_ONCE);
      const downloaded: UserPictures = {};
      await Promise.all(
        batch.map(async ({ person, url }) => {
          const picture = await download(
            url,
            context.providers[person.source] || null,
          );
          if (picture && picture !== known[person.key]) {
            downloaded[person.key] = picture;
          }
        }),
      );
      if (Object.keys(downloaded).length > 0) {
        send(downloaded);
      }
    }
    void removeUnusedFiles();
  } catch (error) {
    Logger.log(
      `Unable to read the pictures of the users: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * The address to download a small picture from, or null when the address is known to give initials
 * or a default drawing: the initials of the panel are better.
 */
export function toPictureDownloadUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  // Atlassian (Jira Cloud, Bitbucket): the initials of who has no picture
  if (
    host.endsWith(".atl-paas.net") &&
    parsed.pathname.startsWith("/initials/")
  ) {
    return null;
  }
  // Jira Data Center: the avatar everybody has until they choose one
  if (
    parsed.pathname.endsWith("/useravatar") &&
    !parsed.searchParams.has("ownerId")
  ) {
    return null;
  }
  if (host === "gravatar.com" || host.endsWith(".gravatar.com")) {
    // Not found, instead of a generated drawing, for who has no picture
    parsed.searchParams.delete("default");
    parsed.searchParams.set("d", "404");
    parsed.searchParams.delete("size");
    parsed.searchParams.set("s", PICTURE_SIZE);
  } else if (host.endsWith(".githubusercontent.com")) {
    parsed.searchParams.set("s", PICTURE_SIZE);
  } else if (parsed.pathname.includes("/uploads/-/system/user/avatar/")) {
    parsed.searchParams.set("width", PICTURE_SIZE);
  }
  return parsed.toString();
}

/** True when both addresses are on the same server: the only case where credentials are sent */
export function isSameServer(url: string, serverUrl: string): boolean {
  try {
    return new URL(url).origin === new URL(serverUrl).origin;
  } catch {
    return false;
  }
}

function sanitizeRequests(requests: unknown): UserPictureRequest[] {
  if (!Array.isArray(requests)) {
    return [];
  }
  return requests
    .filter(
      (request) =>
        typeof request?.key === "string" &&
        request.key !== "" &&
        typeof request?.name === "string" &&
        request.name !== "" &&
        (request.source === "git" || request.source === "ticket"),
    )
    .slice(0, MAX_PEOPLE_PER_REQUEST)
    .map((request) => ({
      key: request.key,
      name: request.name,
      otherName: typeof request.otherName === "string" ? request.otherName : "",
      url: typeof request.url === "string" ? request.url : "",
      source: request.source,
    }));
}

/**
 * Address of the picture of each person. The ones of the git provider are remembered by name, for
 * the panels that only know names.
 */
async function completeUrls(
  people: UserPictureRequest[],
  host: string,
): Promise<Map<UserPictureRequest, string>> {
  const names = readNames(host);
  let learned = false;
  const urls = new Map<UserPictureRequest, string>();
  for (const person of people) {
    if (person.url && PICTURE_DATA_URI.test(person.url)) {
      urls.set(person, person.url);
      continue;
    }
    const isGit = person.source === "git";
    const address = person.url || (isGit ? names.get(person.name) : "");
    if (!address) {
      continue;
    }
    for (const name of isGit ? [person.name, person.otherName] : []) {
      if (name && names.get(name) !== address) {
        names.set(name, address);
        learned = true;
      }
    }
    const url = toPictureDownloadUrl(address);
    if (url) {
      urls.set(person, url);
    }
  }
  if (learned) {
    await writeNames(host, names);
  }
  return urls;
}

// The names only help the panels that have no address: without them, the others work the same
function readNames(host: string): Map<string, string> {
  try {
    const names = host
      ? CacheManager.get<Record<string, string>>("app", namesCacheKey(host))
      : {};
    return new Map(Object.entries(names || {}));
  } catch {
    return new Map();
  }
}

async function writeNames(
  host: string,
  names: Map<string, string>,
): Promise<void> {
  if (!host) {
    return;
  }
  try {
    await CacheManager.set(
      "app",
      namesCacheKey(host),
      Object.fromEntries(names),
      UNUSED_FILE_TTL_MS,
    );
  } catch {
    // Learned again by the next panel
  }
}

function namesCacheKey(host: string): string {
  return `userPictureUrls:${host}`;
}

function isExpired(stored: StoredPicture): boolean {
  const ttl = stored.picture ? PICTURE_TTL_MS : NO_PICTURE_TTL_MS;
  return Date.now() - stored.at > ttl;
}

/**
 * Name of a picture in the cache: its address, without the signature GitHub adds to the ones of
 * managed users (private-avatars.githubusercontent.com) and of GitHub Enterprise Cloud (ghe.com).
 * It changes each time they are listed.
 */
function cacheKey(url: string): string {
  const parsed = new URL(url);
  for (const signature of SIGNATURE_PARAMS) {
    parsed.searchParams.delete(signature);
  }
  return parsed.toString();
}

function isSigned(url: string): boolean {
  const { searchParams } = new URL(url);
  return SIGNATURE_PARAMS.some((signature) => searchParams.has(signature));
}

function filePath(url: string): string {
  const name = crypto.createHash("sha256").update(cacheKey(url)).digest("hex");
  return path.join(storageDir || "", `${name}.json`);
}

async function readStored(url: string): Promise<StoredPicture | null> {
  const inMemory = memory.get(cacheKey(url));
  if (inMemory || !storageDir) {
    return inMemory || null;
  }
  try {
    const stored = JSON.parse(
      await fs.promises.readFile(filePath(url), "utf8"),
    );
    const valid =
      typeof stored?.at === "number" &&
      (stored.picture === null || PICTURE_DATA_URI.test(stored.picture));
    if (!valid) {
      return null;
    }
    memory.set(cacheKey(url), stored);
    return stored;
  } catch {
    return null; // Not downloaded yet, or a file cut by a crash: downloaded again
  }
}

async function store(url: string, picture: string | null): Promise<void> {
  const stored: StoredPicture = { at: Date.now(), picture };
  memory.set(cacheKey(url), stored);
  if (!storageDir) {
    return;
  }
  try {
    await fs.promises.mkdir(storageDir, { recursive: true });
    // Renamed once complete: another VS Code window may be reading it
    const target = filePath(url);
    const temporary = `${target}.${process.pid}.tmp`;
    await fs.promises.writeFile(temporary, JSON.stringify(stored), "utf8");
    await fs.promises.rename(temporary, target);
  } catch (error) {
    Logger.log(
      `Unable to keep the picture of a user on disk: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/** One download at a time per address, and none for a while after a failure */
function download(
  url: string,
  provider: UserPictureProvider | null,
): Promise<string | null> {
  if ((pausedUntil.get(url) || 0) > Date.now()) {
    return Promise.resolve(null);
  }
  const current = running.get(url);
  if (current) {
    return current;
  }
  const started = downloadNow(url, provider).finally(() => running.delete(url));
  running.set(url, started);
  return started;
}

async function downloadNow(
  url: string,
  provider: UserPictureProvider | null,
): Promise<string | null> {
  try {
    const headers = (await provider?.getPictureHeaders(url)) || {};
    const { type, bytes } = await getImage(url, {
      headers,
      timeoutMs: DOWNLOAD_TIMEOUT_MS,
      maxBytes: MAX_PICTURE_BYTES,
    });
    // A sign-in page, answered instead of the picture, is not an image
    if (!PICTURE_TYPE.test(type) || bytes.length === 0) {
      throw new Error(`not a picture (${type || "no type"})`);
    }
    const picture = `data:${type};base64,${bytes.toString("base64")}`;
    await store(url, picture);
    return picture;
  } catch (error) {
    const status = httpStatusOf(error);
    // A signed address answers the same once it expired: that says nothing about the picture
    if ((status === 404 || status === 410) && !isSigned(url)) {
      await store(url, null);
      return null;
    }
    pausedUntil.set(url, Date.now() + FAILURE_PAUSE_MS);
    Logger.logPerf(
      `Picture of a user not read on ${new URL(url).host}: ${status || (error instanceof Error ? error.name : "error")}`,
    );
    return null;
  }
}

/** Pictures of people nobody saw for a while */
async function removeUnusedFiles(): Promise<void> {
  if (cleaned || !storageDir) {
    return;
  }
  cleaned = true;
  const folder = storageDir;
  try {
    for (const file of await fs.promises.readdir(folder)) {
      const target = path.join(folder, file);
      const { mtimeMs } = await fs.promises.stat(target);
      if (Date.now() - mtimeMs > UNUSED_FILE_TTL_MS) {
        await fs.promises.unlink(target);
      }
    }
  } catch {
    // No folder yet, or another window removed the file first
  }
}
