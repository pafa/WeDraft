use std::{
    fs::File,
    io::Read,
    path::{Path, PathBuf},
    sync::Mutex,
};

use serde::Serialize;
use tauri::{AppHandle, DragDropEvent, Emitter, Manager, RunEvent, State, WindowEvent};

// Match the source limit used by @wedraft/core (JavaScript string length).
const MAX_LENGTH: usize = 1_000_000;
const MAX_BYTES: u64 = 4 * MAX_LENGTH as u64 + 3;
const TOO_LONG: &str = "文件过大，请打开不超过 100 万字符的 Markdown 文件。";
const WRONG_TYPE: &str = "请打开 .md 或 .markdown 格式的文件。";
const READ_ERROR: &str = "无法读取文件，请检查文件是否存在且有读取权限。";
const INVALID_TEXT: &str = "无法识别文件内容，请使用 UTF-8 编码的 Markdown 文本。";
const ONE_FILE: &str = "请一次只打开一个 Markdown 文件。";
const EVENT: &str = "markdown-file";

#[derive(Serialize, Debug)]
pub struct MarkdownFile {
    name: String,
    markdown: String,
}

// Finder can send Opened before the webview and its listener exist. Keep the
// latest request here. The frontend cannot supply an arbitrary filesystem path.
#[derive(Default)]
pub struct PendingFile(Mutex<Option<Result<PathBuf, &'static str>>>);

fn select_file(paths: &[PathBuf]) -> Result<PathBuf, &'static str> {
    let [path] = paths else { return Err(ONE_FILE) };
    let extension = path.extension().and_then(|s| s.to_str()).unwrap_or("");
    if !extension.eq_ignore_ascii_case("md") && !extension.eq_ignore_ascii_case("markdown") {
        return Err(WRONG_TYPE);
    }
    Ok(path.clone())
}

fn read_file(path: &Path) -> Result<MarkdownFile, &'static str> {
    if !path.metadata().map_err(|_| READ_ERROR)?.is_file() {
        return Err(WRONG_TYPE);
    }
    let file = File::open(path).map_err(|_| READ_ERROR)?;
    let mut bytes = Vec::new();
    file.take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| READ_ERROR)?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err(TOO_LONG);
    }
    let text = std::str::from_utf8(&bytes).map_err(|_| INVALID_TEXT)?;
    if text.contains('\0') {
        return Err(INVALID_TEXT);
    }
    let markdown = text
        .trim_start_matches('\u{feff}')
        .replace("\r\n", "\n")
        .replace('\r', "\n");
    if markdown.encode_utf16().count() > MAX_LENGTH {
        return Err(TOO_LONG);
    }
    Ok(MarkdownFile {
        name: path
            .file_name()
            .ok_or(WRONG_TYPE)?
            .to_string_lossy()
            .into_owned(),
        markdown,
    })
}

impl PendingFile {
    fn queue(&self, request: Result<PathBuf, &'static str>) -> &'static str {
        *self.0.lock().expect("pending file lock") = Some(request);
        "open"
    }

    fn take(&self) -> Result<Option<PathBuf>, &'static str> {
        self.0.lock().map_err(|_| READ_ERROR)?.take().transpose()
    }

    fn drag(&self, event: DragDropEvent) -> Option<&'static str> {
        match event {
            DragDropEvent::Enter { paths, .. } => Some(if select_file(&paths).is_ok() {
                "enter"
            } else {
                "invalid"
            }),
            DragDropEvent::Leave => Some("leave"),
            DragDropEvent::Drop { paths, .. } => Some(self.queue(select_file(&paths))),
            _ => None,
        }
    }
}

#[tauri::command]
pub async fn take_markdown_file(
    pending: State<'_, PendingFile>,
) -> Result<Option<MarkdownFile>, &'static str> {
    let Some(path) = pending.take()? else {
        return Ok(None);
    };
    tauri::async_runtime::spawn_blocking(move || read_file(&path))
        .await
        .map_err(|_| READ_ERROR)?
        .map(Some)
}

pub fn handle_event(app: &AppHandle, event: RunEvent) {
    let signal = match event {
        RunEvent::WindowEvent {
            label,
            event: WindowEvent::DragDrop(event),
            ..
        } if label == "main" => app.state::<PendingFile>().drag(event),
        #[cfg(target_os = "macos")]
        RunEvent::Opened { urls } => {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
            let request = match urls.as_slice() {
                [url] if url.scheme() == "file" => url
                    .to_file_path()
                    .map_err(|_| WRONG_TYPE)
                    .and_then(|path| select_file(&[path])),
                [_] => Err(WRONG_TYPE),
                _ => Err(ONE_FILE),
            };
            Some(app.state::<PendingFile>().queue(request))
        }
        _ => None,
    };
    if let Some(signal) = signal {
        let _ = app.emit_to("main", EVENT, signal);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dragging_waits_for_drop_and_delivers_the_file_once() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("拖入 文章.MD");
        std::fs::write(&path, "标题\n\n正文").unwrap();
        let pending = PendingFile::default();
        let paths = vec![path];
        let position = tauri::PhysicalPosition::new(20.0, 50.0);
        let enter = || DragDropEvent::Enter {
            paths: paths.clone(),
            position,
        };
        assert_eq!(pending.drag(enter()), Some("enter"));
        assert_eq!(pending.drag(DragDropEvent::Over { position }), None);
        assert_eq!(pending.drag(DragDropEvent::Leave), Some("leave"));
        assert_eq!(pending.take(), Ok(None));

        assert_eq!(pending.drag(enter()), Some("enter"));
        assert_eq!(
            pending.drag(DragDropEvent::Drop { paths, position }),
            Some("open")
        );
        let received = read_file(&pending.take().unwrap().unwrap()).unwrap();
        assert_eq!(received.markdown, "标题\n\n正文");
        assert_eq!(pending.take(), Ok(None));

        let multiple = vec!["a.md".into(), "b.md".into()];
        assert_eq!(
            pending.drag(DragDropEvent::Enter {
                paths: multiple.clone(),
                position
            }),
            Some("invalid")
        );
        assert_eq!(
            pending.drag(DragDropEvent::Drop {
                paths: multiple,
                position
            }),
            Some("open")
        );
        assert_eq!(pending.take(), Err(ONE_FILE));
    }

    #[test]
    fn accepts_one_markdown_path_and_preserves_contents_and_source_file() {
        let folder = tempfile::tempdir().unwrap();
        for name in ["带 空格.MD", "draft.Markdown"] {
            let path = folder.path().join(name);
            let original = "\u{feff}# 标题\r\n\r\n正文  \r下一行。\r\n";
            std::fs::write(&path, original).unwrap();
            let file = read_file(&select_file(&[path.clone()]).unwrap()).unwrap();
            assert_eq!(file.name, name);
            assert_eq!(file.markdown, "# 标题\n\n正文  \n下一行。\n");
            assert_eq!(std::fs::read_to_string(path).unwrap(), original);
        }
    }

    #[test]
    fn rejects_bad_paths_and_non_text() {
        assert_eq!(select_file(&["a.md".into(), "b.md".into()]), Err(ONE_FILE));
        assert_eq!(select_file(&["a.md.zip".into()]), Err(WRONG_TYPE));
        let folder = tempfile::tempdir().unwrap();
        assert_eq!(read_file(folder.path()).unwrap_err(), WRONG_TYPE);
        let path = folder.path().join("draft.md");
        assert_eq!(read_file(&path).unwrap_err(), READ_ERROR);
        for bytes in [&b"\xff\xfe"[..], b"ab\0cd"] {
            std::fs::write(&path, bytes).unwrap();
            assert_eq!(read_file(&path).unwrap_err(), INVALID_TEXT);
        }
    }

    #[test]
    fn bounds_both_file_reads_and_decoded_source() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("draft.md");
        std::fs::write(&path, "文".repeat(MAX_LENGTH)).unwrap();
        assert!(read_file(&path).is_ok());
        std::fs::write(&path, "🍎".repeat(MAX_LENGTH / 2 + 1)).unwrap();
        assert_eq!(read_file(&path).unwrap_err(), TOO_LONG);
        File::create(&path).unwrap().set_len(MAX_BYTES + 1).unwrap();
        assert_eq!(read_file(&path).unwrap_err(), TOO_LONG);
    }
}
