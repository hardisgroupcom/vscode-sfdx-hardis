/* eslint-disable */
// LWC: ignore parsing errors for import/export, handled by LWC compiler
import "@lwc/synthetic-shadow";
import { createElement } from "lwc";
import { importWithRetry } from "./importWithRetry.js";

console.log("LWC UI initializing...");

const pendingMessages = [];

// Tracks whether the component has already been initialized via an `initialize`
// message (buffered or live). Used to avoid clobbering freshly-loaded data with
// the stale embedded data-init-data placeholder when content loads faster than
// the webview mounts (otherwise a fast-loading panel stays stuck on its spinner).
let componentInitialized = false;

// True while the script of the component is on its way
let componentLoading = false;

function routeMessageToComponent(message) {
  const component = window.lwcComponentInstance;
  if (!component) {
    return;
  }

  if (message.type === "initialize") {
    if (message.data?.images) {
      window.__lwcImages = message.data.images;
      if (typeof component.initializeImages === "function") {
        component.initializeImages(message.data.images);
      }
    }
    if (typeof component.initialize === "function") {
      component.initialize(message.data);
    } else if (typeof component.showPrompt === "function") {
      component.showPrompt(message.data);
    }
    componentInitialized = true;
  }

  if (message.type === "updateTheme") {
    if (message.data?.colorTheme && document?.body) {
      document.body.setAttribute("data-theme", message.data?.colorTheme);
      document.body.setAttribute("data-contrast", message.data?.colorContrast);
      if (typeof component.handleColorThemeMessage === "function") {
        component.handleColorThemeMessage(message.type, message.data);
      }
    }
  }

  if (message.type === "updateTranslations") {
    if (message.data?.translations) {
      window.__lwcTranslations = message.data.translations;
      window.__lwcLocale = message.data.locale || "en";
      if (typeof component.initTranslations === "function") {
        component.initTranslations(message.data);
      }
    }
  }

  if (typeof component.handleMessage === "function") {
    component.handleMessage(message.type, message.data);
  }
}

// Pictures of the users, by class of their avatar (s/avatarUtils). A picture is only shown once the
// browser could read it: until then, and when it can not, the avatar keeps its initials.
function showUserPictures(pictures) {
  for (const [key, picture] of Object.entries(pictures || {})) {
    if (
      !/^hardis-user-[a-z0-9-]+$/.test(key) ||
      !/^data:image\//.test(picture)
    ) {
      continue;
    }
    const image = new Image();
    image.onload = () => {
      let style = document.getElementById(key);
      if (!style) {
        style = document.createElement("style");
        style.id = key;
        document.head.appendChild(style);
      }
      const avatar = `.slds-scope[data-theme] .hardis-avatar.${key}`;
      style.textContent = `${avatar} { background: #ffffff url("${encodeURI(picture)}") center / cover no-repeat; } ${avatar}::before { content: none; }`;
    };
    image.src = picture;
  }
}

function flushPendingMessages() {
  if (!window.lwcComponentInstance || pendingMessages.length === 0) {
    return;
  }
  const messagesToProcess = pendingMessages.splice(0, pendingMessages.length);
  messagesToProcess.forEach((msg) => routeMessageToComponent(msg));
}

// VS Code keeps the scripts of a webview in a cache, by address: a script that arrived cut short
// would come back cut short
function askScriptsAtNewAddress() {
  scriptsAddressSuffix = `?retry=${Date.now()}`;
}
let scriptsAddressSuffix = "";
const getScriptFilename = __webpack_get_script_filename__;
__webpack_get_script_filename__ = (chunkId) =>
  getScriptFilename(chunkId) + scriptsAddressSuffix;

// Static import map for all LWC modules (ensures Webpack bundles them)
const lwcModules = {
  "s-welcome": () => import("s/welcome"),
  "s-prompt-input": () => import("s/promptInput"),
  "s-command-execution": () => import("s/commandExecution"),
  "s-pipeline": () => import("s/pipeline"),
  "s-pipeline-config": () => import("s/pipelineConfig"),
  "s-monitoring-config": () => import("s/monitoringConfig"),
  "s-extension-config": () => import("s/extensionConfig"),
  "s-metadata-dependencies": () => import("s/metadataDependencies"),
  "s-metadata-retriever": () => import("s/metadataRetriever"),
  "s-multiline-helptext": () => import("s/multilineHelptext"),
  "s-installed-packages": () => import("s/installedPackages"),
  "s-org-manager": () => import("s/orgManager"),
  "s-org-monitoring": () => import("s/orgMonitoring"),
  "s-package-xml": () => import("s/packageXml"),
  "s-data-workbench": () => import("s/dataWorkbench"),
  "s-backpromote": () => import("s/backpromote"),
  "s-dora-metrics": () => import("s/doraMetrics"),
  "s-scratch-org-pool": () => import("s/scratchOrgPool"),
  "s-replacement-rules": () => import("s/replacementRules"),
  "s-org-init": () => import("s/orgInit"),
  "s-files-workbench": () => import("s/filesWorkbench"),
  "s-documentation-workbench": () => import("s/documentationWorkbench"),
  "s-documentation-config": () => import("s/documentationConfig"),
  "s-setup": () => import("s/setup"),
  "s-spinner": () => import("s/spinner"),
  "s-apex-tests-select": () => import("s/apexTestsSelect"),
};

// Communication bridge between VS Code webview and LWC components
window.vscodeAPI = acquireVsCodeApi();

// Function to send messages to VS Code
window.sendMessageToVSCode = function (message) {
  console.log("Sending message to VS Code:", message);
  // Values read from @track / @api properties are LWC reactive proxies, and the
  // structured clone used by postMessage cannot serialize them (DataCloneError).
  // Send a plain deep copy so any message payload can carry arrays and objects.
  let payload = message;
  try {
    payload = JSON.parse(JSON.stringify(message));
  } catch (error) {
    console.error("Unable to serialize message to VS Code:", error);
  }
  window.vscodeAPI.postMessage(payload);
};

// Listen for messages from VS Code
window.addEventListener("message", (event) => {
  const message = event.data;
  console.log("Received message from VS Code:", message);

  if (message?.type === "userPictures") {
    showUserPictures(message.data?.pictures);
    return;
  }

  if (!window.lwcComponentInstance) {
    pendingMessages.push(message);
    return;
  }

  routeMessageToComponent(message);
});

// A render error in the component mounted at the root has no LWC parent to catch it, so the
// panel would simply stay empty with the failure visible only in the developer console. Paint a
// plain-DOM message instead, so the panel always says something went wrong.
window.addEventListener("error", (event) => {
  // A script of the panel that arrives cut short is loaded again: nothing is lost yet
  if (!componentLoading) {
    showPanelError((event && event.message) || "");
  }
});

function showPanelError(detail) {
  const appContainer = document.getElementById("app");
  if (!appContainer || appContainer.childElementCount > 0) {
    return;
  }
  const translations = window.__lwcTranslations || {};
  const message =
    translations.panelCouldNotBeDisplayed ||
    "This panel could not be displayed.";
  const box = document.createElement("div");
  box.className = "hardis-note error";
  box.setAttribute("role", "alert");
  box.textContent = detail ? `${message} ${detail}` : message;
  appContainer.appendChild(box);
}

// Wait for DOM to be ready
document.addEventListener("DOMContentLoaded", async () => {
  console.log("DOM ready, creating LWC component...");

  try {
    // Find the app container and mount the component
    const appContainer = document.getElementById("app");
    if (appContainer) {
      // Get lwc to instanciate
      const lwcId = appContainer.getAttribute("data-lwc-id");
      const initDataAttr = appContainer.getAttribute("data-init-data");

      console.log(`LWC ID: ${lwcId}`);

      let initData = null;
      if (initDataAttr && initDataAttr !== "{}") {
        try {
          // Decode HTML entities first
          const decodedData = initDataAttr
            .replace(/&quot;/g, '"')
            .replace(/&#39;/g, "'");
          initData = JSON.parse(decodedData);
        } catch (parseError) {
          console.error("Error parsing init data:", parseError);
        }
      }

      // Handle dynamic IDs by extracting the base component name
      let lwcImportFn = lwcModules[lwcId];
      if (!lwcImportFn) {
        // Try to find a matching base component (e.g., s-command-execution-41208 -> s-command-execution)
        const baseId = Object.keys(lwcModules).find((id) =>
          lwcId.startsWith(id),
        );
        if (baseId) {
          lwcImportFn = lwcModules[baseId];
          console.log(`Found base component ${baseId} for dynamic ID ${lwcId}`);
        }
      }

      if (!lwcImportFn) {
        console.error(`❌ No LWC class found for ID: ${lwcId}`);
        return;
      }
      // Expose translations globally BEFORE createElement so SharedMixin.connectedCallback
      // can read them on first mount - zero-delay translation on first render.
      if (initData?.translations) {
        window.__lwcTranslations = initData.translations;
        window.__lwcLocale = initData.locale || "en";
      }
      if (initData?.images) {
        window.__lwcImages = initData.images;
      }

      // Dynamically import the LWC class using the static import map
      componentLoading = true;
      const lwcClass = (
        await importWithRetry(lwcImportFn, askScriptsAtNewAddress)
      ).default;
      componentLoading = false;

      // Create the LWC element
      const element = createElement(lwcId, { is: lwcClass });

      // Store reference for message handling
      window.lwcComponentInstance = element;

      // Add element to DOM first
      appContainer.appendChild(element);
      console.log("✅ LWC component mounted successfully!");

      flushPendingMessages();

      // Tell the extension the page is booted and the component is mounted:
      // it re-sends the initialization data, covering the case where the
      // initial "initialize" postMessage was dropped because it was sent
      // before this page finished loading (slow machine / heavy startup).
      window.sendMessageToVSCode({ type: "webviewReady", lwcId: lwcId });

      // Avoid flash of unthemed content by applying theme early
      if (initData?.colorTheme && element.handleColorThemeMessage) {
        element.handleColorThemeMessage("updateTheme", {
          colorTheme: initData.colorTheme,
          colorContrast: initData.colorContrast,
        });
      }

      // Wait a bit for the component to fully initialize
      setTimeout(() => {
        // Only apply the embedded init data if no initialize message has been
        // delivered yet. Otherwise the stale placeholder baked into the HTML
        // (e.g. { loading: true }) would clobber fresher data already received
        // by message - which happens when content loads before the webview
        // finishes mounting, leaving fast panels stuck on their spinner.
        if (initData && !componentInitialized) {
          if (typeof element.initialize === "function") {
            element.initialize(initData);
          } else if (typeof element.showPrompt === "function") {
            // For prompt input component
            element.showPrompt(initData);
          }
        }
      }, 100);
    } else {
      console.error("❌ App container not found");
    }
  } catch (error) {
    console.error("❌ Error creating LWC component:", error);
    componentLoading = false;
    showPanelError(error?.message || "");
  }
});
