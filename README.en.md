# 繁簡易搜 Chinese-Find

[繁體中文](./README.md)｜English

Type a keyword once and find every written form of it on the page: Traditional, Simplified, and variants. Search 「線」 and 「线」 and 「綫」 come back too.

**Install**: [Chrome](https://chromewebstore.google.com/detail/chinese-find/ggdpaigngdljdilmcbdeeffahjpmgema)｜[Edge](https://microsoftedge.microsoft.com/addons/detail/peebdkhlndmpmhdlgalnkcmkklipockf)｜[Firefox](https://addons.mozilla.org/addon/chinese-find/)

## Features

- **Every written form at once**: one keyword matches all of them
- **Multiple keywords**: up to five, separated by spaces, each in its own colour; quote a phrase (`「…」`, `"…"`) to search it whole
- **Full-width Latin and digits**: `ＡＢＣ` and `２０２６` match their half-width forms
- **Full list in the side panel**: every result with its context, one click away, loading more as you scroll
- **Recent searches**: your last five queries, one click to run again; can be turned off or cleared, and stays on this device
- **Whole-page conversion**: Traditional to Simplified or back, from the context menu or the popup — with undo
- **Same-origin iframes are searched too**: frames the extension cannot read are reported
- **Search a selection**: select text, right-click, and search all its forms
- **Customisable**: colours, shortcut, in-page status bar and theme, all on the settings page
- **Leaves pages alone**: highlights are painted without touching the page's content
- **Open source**: the code is on GitHub

## Usage

1. Press `Alt+Shift+F`, or click the toolbar icon (changeable in your browser's extension shortcut settings)
2. Type a keyword; `Enter` jumps to the next result
3. Highlights stay after the window closes, so you can keep working on the page

| Key | Action |
| --- | --- |
| `Alt+Shift+F` | Open the search window (changeable) |
| `Enter` / `Shift+Enter` | In the window: next / previous |
| `Enter` / `Shift+Enter` | In the window or on the page: next / previous |
| `Esc` | On the page: clear highlights |

The first install opens a short guide that walks through pinning the icon and running a search. You can reopen it from the settings page.

## Known limitations

- **PDF**: the browser's built-in PDF viewer does not let extensions read the page. Download the file or search the original web page instead.
- **Browser-internal pages**: `chrome://`, `edge://`, the extension stores and similar pages are off limits.
- **Local files**: `file://` pages need "Allow access to file URLs" enabled in the extension's settings.
- **Embedded frames (iframes)**: same-origin frames are searched too; cross-origin frames cannot be read by the extension, and the popup notes when some frames were skipped.
- **Selection search and page conversion**: these still operate on the top-level page only; text inside same-origin frames is not converted or searched from a selection.

## Privacy

Nothing is sent anywhere while you use it, and nothing is collected. Your settings and recent searches stay on this device; recent searches can be turned off and cleared at any time. The one request that leaves the machine happens after you uninstall: the browser opens an optional short survey. See the [privacy policy](./PRIVACY-POLICY.md).

## Acknowledgements

The Traditional, Simplified and variant data comes from [**CHAR**](https://github.com/yukiyuqichen/CHAR). Thanks to its team.

## License

MIT
