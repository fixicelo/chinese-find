import { triggerPageConversion } from "~/shared/utils";
import { Menu, type MenuId, Target } from "~/types/messaging";
import { shouldOpenGuide } from "~/shared/version";

type SidePanelApi = {
  setPanelBehavior?: (options: {
    openPanelOnActionClick: boolean;
  }) => Promise<void>;
};

function configureSidePanel(): void {
  const sidePanel = (browser as unknown as { sidePanel?: SidePanelApi })
    .sidePanel;
  if (typeof sidePanel?.setPanelBehavior !== "function") return;

  void sidePanel
    .setPanelBehavior({ openPanelOnActionClick: false })
    .catch((error) => {
      console.error("[ChineseFind] Failed to configure side panel", error);
    });
}

export default defineBackground(() => {
  configureSidePanel();

  const CONVERT_PAGE_TO_TRADITIONAL_MENU_ID: MenuId =
    "convert-page-to-traditional";
  const CONVERT_PAGE_TO_SIMPLIFIED_MENU_ID: MenuId =
    "convert-page-to-simplified";
  const SEARCH_SELECTION_MENU_ID: MenuId = "search-selection";

  browser.runtime.onInstalled.addListener(async (details) => {
    try {
      await browser.contextMenus.removeAll();
    } catch (error) {
      console.error("[ChineseFind] Failed to clear context menus", error);
    }

    browser.contextMenus.create({
      id: "parent-menu",
      title: "繁簡易搜",
      contexts: ["page", "selection"],
    });

    browser.contextMenus.create({
      id: CONVERT_PAGE_TO_TRADITIONAL_MENU_ID,
      parentId: "parent-menu",
      title: "轉換網頁為繁體",
      contexts: ["page"],
    });

    browser.contextMenus.create({
      id: CONVERT_PAGE_TO_SIMPLIFIED_MENU_ID,
      parentId: "parent-menu",
      title: "转换网页为简体",
      contexts: ["page"],
    });

    browser.contextMenus.create({
      id: "separator",
      parentId: "parent-menu",
      type: "separator",
      contexts: ["selection"],
    });

    browser.contextMenus.create({
      id: SEARCH_SELECTION_MENU_ID,
      parentId: "parent-menu",
      title: "搜尋選取的文字",
      contexts: ["selection"],
    });

    if (shouldOpenGuide(details, browser.runtime.getManifest().version)) {
      const onboardingUrl = browser.runtime.getURL(
        "/onboarding.html" as Parameters<typeof browser.runtime.getURL>[0],
      );
      void browser.tabs.create({ url: onboardingUrl });
    }
  });

  const openActionPopup = async (): Promise<void> => {
    const apis = browser as unknown as {
      action?: { openPopup?: () => Promise<void> };
      browserAction?: { openPopup?: () => Promise<void> };
    };
    const action = apis.action ?? apis.browserAction;
    if (typeof action?.openPopup !== "function") return;
    await action.openPopup();
  };

  browser.contextMenus.onClicked.addListener(async (info, tab) => {
    try {
      const tabId = tab?.id;
      if (tabId === undefined) {
        return;
      }

      const menuId = info.menuItemId as MenuId;

      if (menuId === CONVERT_PAGE_TO_TRADITIONAL_MENU_ID) {
        await triggerPageConversion(tabId, Target.Traditional);
      } else if (menuId === CONVERT_PAGE_TO_SIMPLIFIED_MENU_ID) {
        await triggerPageConversion(tabId, Target.Simplified);
      } else if (menuId === SEARCH_SELECTION_MENU_ID) {
        const selectionText = info.selectionText;
        if (selectionText) {
          // Kick the search off, but open the popup before awaiting it:
          // action.openPopup() needs the click's user gesture, and an await
          // in between can spend it. The popup is pushed the result once the
          // content script finishes, so opening first loses nothing.
          const search = browser.tabs
            .sendMessage(tabId, {
              menu: Menu.SearchSelection,
              text: selectionText,
            })
            .catch((error) => {
              console.error("[ChineseFind] Failed to search selection", error);
            });

          try {
            await openActionPopup();
          } catch (error) {
            console.error("[ChineseFind] Failed to open popup", error);
          }

          await search;
        }
      }
    } catch (error) {
      console.error("[ChineseFind] Context menu action failed", error);
    }
  });
});
