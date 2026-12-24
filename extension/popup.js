// Efekta AI Bridge - Popup UI Script
function getExtensionVersion() {
  try {
    if (typeof chrome !== "undefined" && chrome.runtime && typeof chrome.runtime.getManifest === "function") {
      const manifest = chrome.runtime.getManifest();
      if (manifest && manifest.version) {
        return String(manifest.version).replace(/^v/i, "");
      }
    }
  } catch (_) {}
  return "1.0.0";
}

function renderStatus(res) {
  const indicator = document.getElementById("indicator");
  const daemonEl = document.getElementById("daemon-status");
  const tabEl = document.getElementById("tab-status");
  const doctorTip = document.getElementById("doctor-tip");

  if (!res) {
    indicator.className = "badge err";
    daemonEl.textContent = "Disconnected";
    daemonEl.style.color = "#ef4444";
    tabEl.textContent = "Unknown";
    if (doctorTip) doctorTip.hidden = false;
    return;
  }

  if (res.wsConnected) {
    daemonEl.textContent = "Connected ✓";
    daemonEl.style.color = "#22c55e";
  } else {
    daemonEl.textContent = "Waiting for CLI...";
    daemonEl.style.color = "#eab308";
  }
  if (doctorTip) {
    doctorTip.hidden = !!res.wsConnected;
  }

  if (res.hasEfektaTab) {
    tabEl.textContent = "Found ✓";
    tabEl.style.color = "#22c55e";
  } else {
    tabEl.textContent = "Not Open ✗";
    tabEl.style.color = "#ef4444";
  }

  indicator.className = res.wsConnected && res.hasEfektaTab ? "badge ok" : "badge err";
}

function refresh() {
  chrome.runtime.sendMessage({ type: "POPUP_GET_STATUS" }, (res) => {
    if (chrome.runtime.lastError) {
      renderStatus(null);
      return;
    }
    renderStatus(res);
  });
}

const reconnectBtn = document.getElementById("reconnect-btn");
reconnectBtn.addEventListener("click", () => {
  reconnectBtn.disabled = true;
  chrome.runtime.sendMessage({ type: "POPUP_RECONNECT" }, (res) => {
    reconnectBtn.disabled = false;
    if (chrome.runtime.lastError) {
      renderStatus(null);
      return;
    }
    renderStatus(res);
  });
});

const extVersionEl = document.getElementById("ext-version");
if (extVersionEl) {
  extVersionEl.textContent = `v${getExtensionVersion()}`;
}

refresh();
