/* eslint-disable */
// LWC: ignore parsing errors for import/export, handled by LWC compiler
// @ts-nocheck
// eslint-env es6

/**
 * Shared helpers for the avatars of the users: tables (avatarText cell type), Pull Requests,
 * tickets, DevOps Pipeline diagram.
 *
 * Kept in a single service module so every component renders the same
 * initials and the same stable color variant for a given name.
 *
 * The initials go in the data-initials attribute of the avatar, and the style sheet draws them:
 * they are not part of the text, so copying a cell only copies the name.
 *
 * getUserAvatarClass also asks the extension for the picture of the user. Its class is the only
 * link between both: once the picture is there, a style rule of that class shows it everywhere the
 * user is drawn (see userPictures in index.js), without rendering anything again.
 */

// Number of avatar color variants declared in global-theme.css
// (.hardis-avatar-c0 ... .hardis-avatar-c5).
const AVATAR_COLOR_VARIANTS = 6;

// Address each user was asked with: a user is asked once, and again when an address shows up
const requestedPictures = new Map();
// First address seen for each name: another address is another person with the same name
const firstAddresses = new Map();
let picturesToRequest = [];

/**
 * Deterministic hash used to pick a stable avatar color variant per name.
 * @param {string} str value to hash
 * @returns {number} positive hash
 */
export function hashString(str) {
  let hash = 0;
  const value = str || "";
  for (let i = 0; i < value.length; i++) {
    hash = (hash * 31 + value.charCodeAt(i)) | 0;
  }
  return Math.abs(hash);
}

/**
 * CSS classes for an initials avatar, with a color variant stable per name.
 * @param {string} name value driving the color variant
 * @returns {string} avatar CSS classes
 */
export function getAvatarClass(name) {
  return `hardis-avatar hardis-avatar-c${hashString(name) % AVATAR_COLOR_VARIANTS}`;
}

/**
 * CSS classes of the avatar of a user of the git provider or of the ticketing tool: the initials,
 * then the picture of the user once the extension found it. For the users of a Salesforce org,
 * which have no picture, see getAvatarClass.
 * @param {string} name name shown next to the avatar
 * @param {string} [pictureUrl] address the provider gives. Without it, the picture is found by name
 *   when another panel already showed that user
 * @param {string} [source] "git", or "ticket" for the ticketing tool
 * @param {string} [otherName] another name the panels without address may know that user by
 * @returns {string} avatar CSS classes
 */
export function getUserAvatarClass(
  name,
  pictureUrl,
  source = "git",
  otherName = "",
) {
  const avatarClass = getAvatarClass(name);
  if (!name || name === "unknown") {
    return avatarClass;
  }
  const key = userKey(name, pictureUrl, source);
  requestPicture({
    key,
    name,
    url: pictureUrl || "",
    source,
    ...(otherName && otherName !== name ? { otherName } : {}),
  });
  return `${avatarClass} ${key}`;
}

/**
 * Two initials derived from a display name (e.g. "Nicolas Vuillamy" -> "NV").
 * Returns an empty string when the name is unknown: call sites that need a
 * placeholder can fall back to "?" themselves.
 * @param {string} name display name
 * @returns {string} initials, or "" when unknown
 */
export function getInitials(name) {
  if (!name) {
    return "";
  }
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) {
    return "";
  }
  if (words.length === 1) {
    return words[0].slice(0, 2).toUpperCase();
  }
  return (words[0].charAt(0) + words[words.length - 1].charAt(0)).toUpperCase();
}

/**
 * Two initials derived from a username
 * (e.g. "nicolas.vuillamy@cloudity.com" -> "NV").
 * @param {string} username username or login
 * @returns {string} initials, or "?" when unknown
 */
export function getUsernameInitials(username) {
  if (!username) {
    return "?";
  }
  const namePart = username.toString().split("@")[0];
  const words = namePart.split(/[.\-_]+/).filter(Boolean);
  if (words.length === 0) {
    return namePart.slice(0, 2).toUpperCase();
  }
  if (words.length === 1) {
    return words[0].slice(0, 2).toUpperCase();
  }
  return (words[0].charAt(0) + words[1].charAt(0)).toUpperCase();
}

// Two people can have the same display name (Azure DevOps, Bitbucket, Jira): each one has a key
function userKey(name, pictureUrl, source) {
  const key = `hardis-user-${source}-${hashString(name).toString(36)}-${name.length}`;
  if (!pictureUrl) {
    return key;
  }
  if (!firstAddresses.has(key)) {
    firstAddresses.set(key, pictureUrl);
  }
  return firstAddresses.get(key) === pictureUrl
    ? key
    : `${key}-${hashString(pictureUrl).toString(36)}`;
}

// One message for all the users of a rendering
function requestPicture(person) {
  const asked = requestedPictures.get(person.key);
  if (asked !== undefined && (asked === person.url || !person.url)) {
    return;
  }
  requestedPictures.set(person.key, person.url);
  picturesToRequest.push(person);
  if (picturesToRequest.length > 1) {
    return;
  }
  setTimeout(() => {
    const people = picturesToRequest;
    picturesToRequest = [];
    window.sendMessageToVSCode?.({
      type: "requestUserPictures",
      data: { people },
    });
  }, 0);
}
