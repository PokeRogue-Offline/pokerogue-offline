#!/usr/bin/env node
/**
 * Patch: canvas-scale-fix.js
 *
 * Injects a JavaScript scaling fix that ensures the game canvas (#app container)
 * always fits the WebView viewport correctly, regardless of device, Android version,
 * or inset handling behaviour.
 *
 * Root cause:
 *   Phaser's scale manager measures the viewport at init time, but on Android 16+
 *   with edge-to-edge enforcement, insets may not have settled yet, causing the
 *   canvas to render at the wrong size. Portrait mode is particularly affected.
 *
 * Fix:
 *   After the page loads (and on every resize/orientation change), measure the
 *   actual WebView client dimensions and CSS-transform the #app container to fit.
 *   This approach is adapted from PodarSmarty's native Android client and sidesteps
 *   Phaser's scale manager entirely for the final display scaling.
 *
 * Keyboard guard (Enhanced Run History search box only):
 *   iOS shrinks visualViewport when the keyboard opens, which would shrink the
 *   whole game to a third of its size. While the search input (marked with
 *   data-pkr-hold-scale) is focused the current scale is kept; afterwards a
 *   height left short by the keyboard is not trusted. No other input is affected.
 *
 * Targets: pokerogue-src/dist/index.html
 */

const fs   = require("fs");
const path = require("path");

const TARGET = path.join("pokerogue-src", "dist", "index.html");

if (!fs.existsSync(TARGET)) {
  console.error(`ERROR: Could not find target file: ${TARGET}`);
  console.error("Make sure this runs after the build step (dist/ must exist).");
  process.exit(1);
}

let src = fs.readFileSync(TARGET, "utf8");

const MARKER = "canvas-scale-fix";

if (src.includes(MARKER)) {
  console.log("Canvas scale fix already present, skipping.");
  process.exit(0);
}

if (!src.includes("</body>")) {
  console.error("ERROR: Could not find </body> in index.html.");
  process.exit(1);
}

const SCRIPT = `
  <script id="${MARKER}">
    // Adapted from PodarSmarty's offline rogue client.
    // CSS-transforms the #app container to always fit the WebView viewport,
    // regardless of Android inset behaviour or Phaser scale manager timing.
    (function () {
      // Viewport size last seen while the run history search box was not in use.
      var fullSize = null;
      // Set once that box has had focus, until the viewport is whole again.
      var keyboardUsed = false;

      function holdsScale(el) {
        return !!(el && el.hasAttribute && el.hasAttribute('data-pkr-hold-scale'));
      }

      function fixScale() {
        var gameContainer = document.getElementById('app');
        if (!gameContainer) return;

        // visualViewport gives the actual visible area, excluding system UI
        // and any browser chrome. Falls back to clientWidth/Height if not available.
        var vv = window.visualViewport;
        var webViewWidth  = vv ? vv.width  : document.documentElement.clientWidth;
        var webViewHeight = vv ? vv.height : document.documentElement.clientHeight;

        if (holdsScale(document.activeElement)) {
          keyboardUsed = true;
          if (fullSize && Math.abs(fullSize.width - webViewWidth) < 1) return;
          // Rotated with the keyboard open: the layout viewport ignores the keyboard.
          webViewWidth  = document.documentElement.clientWidth;
          webViewHeight = document.documentElement.clientHeight;
        } else if (keyboardUsed && fullSize && Math.abs(fullSize.width - webViewWidth) < 1
            && webViewHeight < fullSize.height) {
          webViewHeight = fullSize.height;
        } else {
          keyboardUsed = false;
          fullSize = { width: webViewWidth, height: webViewHeight };
        }

        var gameWidth     = gameContainer.offsetWidth;
        var gameHeight    = gameContainer.offsetHeight;
        if (!gameWidth || !gameHeight) return;

        var scaleX = webViewWidth  / gameWidth;
        var scaleY = webViewHeight / gameHeight;
        var scale  = Math.min(scaleX, scaleY);

        gameContainer.style.transform       = 'scale(' + scale + ')';
        gameContainer.style.transformOrigin = 'left top';
        gameContainer.style.marginTop       = 'env(safe-area-inset-top, 0px)';
      }

      // Run after initial render with a small delay to let iOS settle
      window.addEventListener('load', function() { setTimeout(fixScale, 100); });
      // Re-run on resize and orientation change
      window.addEventListener('resize', fixScale);
      if (window.visualViewport) {
        window.visualViewport.addEventListener('resize', fixScale);
      }
      document.addEventListener('focusout', function (event) {
        if (!holdsScale(event.target)) return;
        setTimeout(function () {
          window.scrollTo(0, 0);
          fixScale();
        }, 300);
      });
      window.addEventListener('orientationchange', function () {
        // Small delay to let the viewport settle after rotation
        setTimeout(fixScale, 100);
      });
    })();
  </script>`;

const patched = src.replace("</body>", `${SCRIPT}\n</body>`);

if (patched === src) {
  console.error("ERROR: Replacement produced no change.");
  process.exit(1);
}

fs.writeFileSync(TARGET, patched, "utf8");
console.log(`Injected canvas scale fix into ${TARGET}`);
console.log("Canvas scale fix applied successfully.");
