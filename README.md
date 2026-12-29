# WF Section Copier

A local Chrome extension. You pick a section on any live site (for example a WordPress or Elementor site), and it pastes into the **Webflow Designer** as native elements with classes, including tablet and mobile styles.

## Install (unpacked)
1. Go to `chrome://extensions` and turn on **Developer mode** (top right).
2. Click **Load unpacked** and select this `wf-section-copier` folder.
3. Pin the extension. Optional: change the shortcut at `chrome://extensions/shortcuts` (the default is **Alt+Shift+W**).

## Use
1. Open the live site. Make the window **at least 992px wide** so the desktop styles are captured correctly.
2. Click the extension icon or press Alt+Shift+W.
3. Hover over a section and click it. Use **↑ / ↓** to move to the parent or child element, **Enter** to select, and **Esc** to close.
4. Wait a few seconds while it loads the page at 980, 760 and 390px to capture the responsive styles. The result is copied automatically. You can also press **Copy for Webflow**.
5. In the Webflow Designer, select a parent element (or the Body) and press **Ctrl+V**.

**Copy as Embed** is the fallback for complex widgets such as sliders and tabs. It pastes a single Embed element with its own `<style>` and media queries. It looks correct, but you can't edit it as native elements.

## How it maps elements
| Source | Webflow |
|---|---|
| div / section / header / footer / nav / article… | Div Block (with the matching tag) |
| h1–h6, p, blockquote | Heading, Paragraph, Blockquote |
| a | Text Link, or Link Block if it contains block elements |
| button | Button |
| img / picture | Image (uses the original URL; lazy-load `data-src` is detected) |
| ul/ol/li | List / List Item |
| strong/b, em/i, span, br | Bold, Italic, Span, line break (inside text) |
| svg, iframe, video, form, table, input, icon `<i>` | HTML Embed |

## Styles
- Each element gets one class. Elements with identical styles share a class. Names come from the original classes, with WordPress/Elementor noise removed, plus your prefix (default `wp-`).
- Only properties that differ from the defaults are kept. Layout values are read as **authored** (`50%`, `auto`, `1fr 1fr`, `margin: auto`) rather than as computed pixels.
- Tablet, mobile-landscape and mobile variants are captured by loading the page in a hidden, sandboxed iframe. If a site blocks framing, only desktop styles are copied and the panel tells you.

## Known limits
- **Images** keep their original URLs and are not uploaded to Webflow Assets. Re-upload them before you take the old WordPress site down.
- **Fonts**: the `font-family` is kept, but you need to add the font to the Webflow project.
- `::before` / `::after`, icon fonts, hover states, animations and JS behaviour (sliders, tabs) are not converted. Use **Copy as Embed** for those.
- Webflow's clipboard format is undocumented. If a paste ever does nothing, open the console on the source page: `window.__WFC__` is available for debugging.

## Files
- `background.js` injects the picker when you click the icon.
- `content/converter.js` converts the DOM and computed styles into Webflow clipboard JSON (`@webflow/XscpData`).
- `content/picker.js` is the hover/select UI and the copy panel.
- `test/index.html` is a sample WordPress-style page. Serve the folder with `python -m http.server` to try it.
