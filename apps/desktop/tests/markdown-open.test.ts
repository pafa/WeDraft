// @vitest-environment jsdom

import { act, createElement, StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { App } from "../src/App.js";
import { defaultSettings, useEditorStore } from "../src/stores/editor-store.js";

const native = vi.hoisted(() => ({
  pickup: vi.fn(),
  save: vi.fn(),
  history: vi.fn(),
  listeners: new Set<(event: { payload: string }) => void>(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string, args: unknown) => {
    switch (command) {
      case "initialize_storage": return;
      case "load_settings": return { ...defaultSettings, defaultAuthor: "编辑部" };
      case "list_articles": return native.history();
      case "take_markdown_file": return native.pickup();
      case "save_article": return native.save(args);
      default: throw new Error(command);
    }
  },
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, listener: (event: { payload: string }) => void) => {
    expect(name).toBe("markdown-file");
    native.listeners.add(listener);
    return () => native.listeners.delete(listener);
  },
}));
vi.mock("@tauri-apps/plugin-opener", () => ({ openUrl: vi.fn() }));

const first = { name: "一篇 文章.MD", markdown: "# 新标题\n\n第一段。\n\n---\n\n## 参考链接\n\n1. [示例](https://example.com)" };
const second = { name: "第二篇.md", markdown: "另一篇\n\n新的正文" };
const editor = () => document.querySelector<HTMLTextAreaElement>("textarea.markdown-editor");
const state = useEditorStore.getState;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("__TAURI_INTERNALS__", {});
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) => { fn(0); return 1; });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  native.pickup.mockReset().mockResolvedValue(null);
  native.save.mockReset();
  native.history.mockReset().mockReturnValue([]);
  state().newArticle();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(async () => root.unmount());
  expect(native.listeners.size).toBe(0);
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

async function mount() {
  await act(async () => root.render(createElement(StrictMode, null, createElement(App))));
  expect(native.listeners.size).toBe(1);
  expect(native.pickup).toHaveBeenCalledTimes(1);
}

async function signal(payload: string) {
  await act(async () => native.listeners.forEach(listener => listener({ payload })));
}

async function click(label: string) {
  const button = [...document.querySelectorAll("button")].find(b => b.textContent?.includes(label));
  expect(button).toBeDefined();
  await act(async () => button!.click());
}

it("启动时接收已选文件，保留原文和默认作者；未修改时可直接打开下一篇", async () => {
  native.pickup.mockResolvedValueOnce(first);
  await mount();
  const id = state().articleId;
  expect(editor()?.value).toBe(first.markdown);
  expect(document.querySelector(".wechat-article")?.textContent).toContain("参考链接");
  expect(state().author).toBe("编辑部");
  await signal("enter");
  expect(document.querySelector('[role="status"]')?.textContent).toContain("松开");
  native.pickup.mockResolvedValueOnce(second);
  await signal("open");
  expect(document.querySelector(".markdown-drop-hint")).toBeNull();
  expect(editor()?.value).toBe(second.markdown);
  expect(state().articleId).not.toBe(id);
  expect(native.save).not.toHaveBeenCalled();
});

it("从最近文章拖入文件，读取失败和离开窗口均不改变当前稿", async () => {
  await mount();
  await click("最近文章");
  await signal("invalid");
  await signal("leave");
  expect(document.querySelector(".markdown-drop-hint")).toBeNull();
  native.pickup.mockRejectedValueOnce("请一次只打开一个 Markdown 文件。");
  await signal("open");
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("一次只打开一个");
  expect(editor()).toBeNull();
  native.pickup.mockResolvedValueOnce(first);
  await signal("open");
  expect(editor()?.value).toBe(first.markdown);
  expect(document.querySelector(".markdown-open-error")).toBeNull();
  expect(native.save).not.toHaveBeenCalled();
});

it("读取期间编辑的内容也受保护，取消保留撤回栈，确认后使用新 ID 和独立撤回栈", async () => {
  await mount();
  const oldId = state().articleId;
  let finish!: (value: typeof first) => void;
  native.pickup.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  await signal("open");
  await act(async () => state().setMarkdown("未保存的修改"));
  await act(async () => finish(first));
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain(first.name);
  await click("取消");
  expect(state()).toMatchObject({ articleId: oldId, markdown: "未保存的修改", undoStack: [""] });
  native.pickup.mockResolvedValueOnce(second);
  await signal("open");
  await click("放弃修改并打开");
  expect(state().articleId).not.toBe(oldId);
  expect(state()).toMatchObject({ markdown: second.markdown, undoStack: [], redoStack: [] });
  expect(native.save).not.toHaveBeenCalled();
});

it("文件内容全部删掉也属于未保存的修改，复制过程中拒绝换稿", async () => {
  native.pickup.mockResolvedValueOnce(first);
  await mount();
  await act(async () => state().setMarkdown(""));
  native.pickup.mockResolvedValueOnce(second);
  await signal("open");
  await click("取消");
  expect(editor()?.value).toBe("");
  await act(async () => state().setCopy({ status: "copying", message: "正在复制" }));
  native.pickup.mockResolvedValueOnce(second);
  await signal("open");
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("正在复制");
  expect(editor()?.value).toBe("");
});

it("历史删除确认期间不叠加打开提示，打开文件不会沿用历史稿的 ID", async () => {
  native.history.mockReturnValue([{
    id: "previous", title: "历史文章", markdown: "历史文章\n\n旧正文",
    author: "原作者", digest: "原摘要", templateId: "jade-notes",
    createdAt: "2026-01-01T00:00:00Z", updatedAt: "2026-01-01T00:00:00Z",
  }]);
  await mount();
  await click("最近文章");
  await click("清空全部");
  native.pickup.mockResolvedValueOnce(first);
  await signal("open");
  expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("请先关闭");
  await click("取消");
  await click("历史文章");
  expect(state().articleId).toBe("previous");
  native.pickup.mockResolvedValueOnce(second);
  await signal("open");
  expect(state().articleId).not.toBe("previous");
  expect(state()).toMatchObject({ markdown: second.markdown, author: "编辑部", digest: "" });
  expect(state().settings.defaultTemplateId).toBe("jade-notes");
  expect(native.save).not.toHaveBeenCalled();
});
