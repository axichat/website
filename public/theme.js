(function () {
  "use strict";

  var storageKey = "axichat-theme";
  var root = document.documentElement;
  var supportsSelectors = typeof document.querySelector === "function" && typeof document.querySelectorAll === "function";
  var darkStyles = supportsSelectors ? document.querySelector("link[data-dark-styles]") : null;

  function readStoredTheme() {
    try {
      var value = window.localStorage.getItem(storageKey);
      return value === "light" || value === "dark" ? value : null;
    } catch (error) {
      return null;
    }
  }

  function writeStoredTheme(theme) {
    try {
      window.localStorage.setItem(storageKey, theme);
    } catch (error) {
      // The active theme still applies when storage is unavailable.
    }
  }

  function updateControls(theme, reveal) {
    var controls = supportsSelectors ? document.querySelectorAll("[data-theme-toggle]") : [];
    var nextTheme = theme === "dark" ? "light" : "dark";
    var index;

    for (index = 0; index < controls.length; index += 1) {
      var control = controls[index];
      var action = "Switch to " + nextTheme + " mode";
      control.setAttribute("aria-label", action);
      control.setAttribute("title", action);
      if (reveal) {
        control.removeAttribute("hidden");
      }
    }
  }

  function updateStatusBadges(theme) {
    var badges = supportsSelectors ? document.querySelectorAll("iframe[data-status-badge]") : [];
    for (var index = 0; index < badges.length; index += 1) {
      var badge = badges[index];
      var url = badge.getAttribute("data-status-badge") + "?theme=" + theme;
      if (badge.getAttribute("src") !== url) {
        var replacement = badge.cloneNode(false);
        replacement.setAttribute("src", url);
        badge.parentNode.replaceChild(replacement, badge);
      }
    }
  }

  function applyTheme(theme, revealControls) {
    root.setAttribute("data-theme", theme);
    root.style.colorScheme = theme;
    if (darkStyles) {
      darkStyles.setAttribute("media", theme === "dark" ? "all" : "not all");
    }
    var themeColors = supportsSelectors ? document.querySelectorAll("meta[data-theme-color]") : [];
    var index;
    for (index = 0; index < themeColors.length; index += 1) {
      var themeColor = themeColors[index];
      themeColor.setAttribute("media", themeColor.getAttribute("data-theme-color") === theme ? "all" : "not all");
    }
    updateControls(theme, revealControls);
    updateStatusBadges(theme);
  }

  function toggleTheme() {
    var nextTheme = root.getAttribute("data-theme") === "dark" ? "light" : "dark";
    writeStoredTheme(nextTheme);
    applyTheme(nextTheme, true);
  }

  function bindControls() {
    var controls = supportsSelectors ? document.querySelectorAll("[data-theme-toggle]") : [];
    var index;
    updateControls(root.getAttribute("data-theme"), true);
    updateStatusBadges(root.getAttribute("data-theme"));
    for (index = 0; index < controls.length; index += 1) {
      if (typeof controls[index].addEventListener === "function") {
        controls[index].addEventListener("click", toggleTheme);
      } else if (typeof controls[index].attachEvent === "function") {
        controls[index].attachEvent("onclick", toggleTheme);
      }
    }
  }

  function handleStorage(event) {
    if (event.key === storageKey) {
      applyTheme(readStoredTheme() || "light", true);
    }
  }

  if (root.hasAttribute("data-system-theme") && window.matchMedia) {
    var scheme = window.matchMedia("(prefers-color-scheme: dark)");
    var followSystem = function () { applyTheme(scheme.matches ? "dark" : "light", false); };
    followSystem();
    if (scheme.addEventListener) scheme.addEventListener("change", followSystem);
    return;
  }
  applyTheme(readStoredTheme() || "light", false);

  if (document.readyState === "loading") {
    if (typeof document.addEventListener === "function") {
      document.addEventListener("DOMContentLoaded", bindControls);
    } else if (typeof window.attachEvent === "function") {
      window.attachEvent("onload", bindControls);
    }
  } else {
    bindControls();
  }

  if (typeof window.addEventListener === "function") {
    window.addEventListener("storage", handleStorage);
  } else if (typeof window.attachEvent === "function") {
    window.attachEvent("onstorage", handleStorage);
  }

})();
