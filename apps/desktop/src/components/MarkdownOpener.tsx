import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { AlertTriangle, FileText } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import type { LocalArticle } from "@wedraft/shared-types";
import { useEditorStore } from "../stores/editor-store.js";

type MarkdownFile = { name: string; markdown: string };
type FileEvent = "enter" | "invalid" | "leave" | "open";

export function MarkdownOpener({ articles, onOpen }: {
  articles: LocalArticle[];
  onOpen: () => void;
}) {
  const [hint, setHint] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState<MarkdownFile | null>(null);
  const original = useRef<{ id: string; markdown: string } | null>(null);

  function openFile(file: MarkdownFile) {
    const store = useEditorStore.getState();
    const id = crypto.randomUUID();
    original.current = { id, markdown: file.markdown };
    store.loadArticle({
      id, title: "", markdown: file.markdown,
      author: store.settings.defaultAuthor, digest: "",
    });
    store.setCopy({ status: "idle", message: `已打开 ${file.name}` });
    setPending(null);
    onOpen();
    requestAnimationFrame(() => {
      if (useEditorStore.getState().articleId !== id) return;
      const editor = document.querySelector<HTMLTextAreaElement>("textarea.markdown-editor");
      editor?.setSelectionRange(0, 0);
      editor?.focus({ preventScroll: true });
    });
  }

  const receive = useEffectEvent((file: MarkdownFile) => {
    if (document.querySelector('[aria-modal="true"]') || pending) {
      setError("请先关闭当前对话框，再打开文件。");
      return;
    }
    // Direct edits in the preview commit to the source on blur.
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.closest("[data-wedraft-edit-kind]")) {
      active.blur();
    }
    const { articleId, markdown, copy } = useEditorStore.getState();
    if (copy.status === "copying") {
      setError("正在复制排版，请稍后再打开文件。");
      return;
    }
    const saved = articles.find(article => article.id === articleId);
    const baseline = saved?.markdown ??
      (original.current?.id === articleId ? original.current.markdown : "");
    if (markdown !== baseline) {
      setPending(file);
    } else {
      openFile(file);
    }
  });

  useEffect(() => {
    if (!("__TAURI_INTERNALS__" in window)) return;
    let disposed = false;
    let reading = Promise.resolve();
    const pickup = () => {
      reading = reading.then(async () => {
        if (disposed) return;
        try {
          const file = await invoke<MarkdownFile | null>("take_markdown_file");
          if (file && !disposed) receive(file);
        } catch (cause) {
          if (!disposed) setError(typeof cause === "string" ? cause : "无法打开 Markdown 文件。");
        }
      });
    };
    // Subscribe before consuming the cold-start request to avoid a gap.
    const subscription = listen<FileEvent>("markdown-file", ({ payload }) => {
      if (disposed) return;
      setHint(payload === "enter" ? "松开以打开 Markdown 文件"
        : payload === "invalid" ? "请拖入一个 .md 或 .markdown 文件" : "");
      if (payload === "open") {
        setError("");
        pickup();
      }
    });
    void subscription.then(pickup).catch(() => {
      if (!disposed) setError("暂时无法接收文件，请重新打开 WeDraft。");
    });
    return () => {
      disposed = true;
      void subscription.then(unlisten => unlisten()).catch(() => {});
    };
  }, []);

  useEffect(() => {
    if (!error) return;
    const timer = window.setTimeout(() => setError(""), 4500);
    return () => window.clearTimeout(timer);
  }, [error]);

  return (
    <>
      {hint && (
        <div className="markdown-drop-hint" role="status">
          <span><FileText size={20} />{hint}</span>
        </div>
      )}
      {error && <div className="markdown-open-error" role="alert">{error}</div>}
      {pending && (
        <div className="confirm-dialog-backdrop markdown-replace">
          <section
            className="confirm-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="markdown-open-title"
            aria-describedby="markdown-open-description"
            onKeyDown={event => {
              if (event.key === "Escape") setPending(null);
              if (event.key === "Tab") {
                event.preventDefault();
                const [cancel, open] = event.currentTarget.querySelectorAll("button");
                (event.target === cancel ? open : cancel)?.focus();
              }
            }}
          >
            <span className="confirm-dialog-icon" aria-hidden><AlertTriangle size={21} /></span>
            <div className="confirm-dialog-copy">
              <h2 id="markdown-open-title">放弃当前修改？</h2>
              <p id="markdown-open-description">
                打开「{pending.name}」会丢失当前未保存的修改。原文件和已保存的历史记录会保留。
              </p>
            </div>
            <div className="confirm-dialog-actions">
              <button className="button secondary" autoFocus onClick={() => setPending(null)}>取消</button>
              <button className="button primary" onClick={() => openFile(pending)}>放弃修改并打开</button>
            </div>
          </section>
        </div>
      )}
    </>
  );
}
