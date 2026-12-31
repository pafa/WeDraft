import { readFileSync } from "node:fs";
import { listTemplates, renderArticle } from "@wedraft/core";
import { copyPreflightIssues } from "@wedraft/validation";
import { describe, expect, it } from "vitest";

import { MARKDOWN_RULES_PROMPT as prompt } from "../src/markdown-rules.js";

describe("Markdown rules prompt", () => {
  it("直接交付完整的 Markdown 文件，不在对话中贴正文", () => {
    expect(prompt).toMatch(/^请把最新的全文排成 WeDraft 可用的 Markdown，/);
    expect(prompt).toContain("生成一个完整的 .md 文件");
    expect(prompt).toContain("只返回附件或下载链接，不贴正文");
    expect(prompt).not.toMatch(/~~~markdown|Markdown 代码块|文件结构示例|交付前在内部核对/);
  });

  it("只排版，不改稿，保留已有结构", () => {
    expect(prompt).toContain("只排版，不改稿");
    expect(prompt).toContain("保留全文和段落顺序，不增删、不改写");
    expect(prompt).toContain("首行保留原标题，不加 #");
    expect(prompt).toContain("关键数字（含单位）");
    expect(prompt).toContain("不新建列表或表格");
  });

  it("只给原有一级章节连续编号，小节不编号", () => {
    expect(prompt).toContain("只标记原有章节");
    expect(prompt).toContain("去掉旧章号");
    expect(prompt).toContain("从“## 1. 标题”起连续编号，不跳号、不重号");
    expect(prompt).toContain("小节用“### 小节标题”，不编号");
  });

  it("保留链接文字，出处只放在文末，参考链接前也有分隔线", () => {
    expect(prompt).toContain("正文（含段尾）不留链接或引注，保留句中链接文字");
    expect(prompt).toContain("图片地址和代码不动");
    expect(prompt).toContain("文末标题固定为“## 参考链接”，不编号");
    expect(prompt).toContain("来源按出现顺序去重");
    expect(prompt).toContain("1. [来源](原网址)");
    expect(prompt).toContain("没有来源就省略整节");
    expect(prompt).toContain("每个一级标题和“## 参考链接”前各加一行 ---，上下各空一行");
    expect(prompt).not.toMatch(/## (?:references?|参考来源|参考资料)/i);
  });
});

describe("Markdown 文件导入", () => {
  const example = readFileSync(new URL("./fixtures/markdown-import.md", import.meta.url), "utf8").trimEnd();

  it("文末非 HTTP(S) 目标保留原值且不会形成不支持的链接", () => {
    const result = renderArticle({
      markdown: "标题\n\n正文\n\n## 参考链接\n\n1. `#sec1`\n2. `/other`\n3. `contact@example.com`",
    });
    expect(copyPreflightIssues(result.issues)).toEqual([]);
    expect(result.html).not.toContain("href=");
    expect(result.plainText).toContain("1. #sec1\n2. /other\n3. contact@example.com");
  });

  it("测试稿包含两章、无编号小节和独立文末列表", () => {
    expect(example).toMatch(/\n\n---\n\n## 1\. .+\n\n/);
    expect(example).toMatch(/\n\n### \D.+\n\n/);
    expect(example).toMatch(/\n\n---\n\n## 2\. .+\n\n/);
    expect(example.split("## 参考链接")[0]).not.toMatch(/https?:\/\//);
    expect(example).toMatch(/\n\n---\n\n## 参考链接\n\n1\. .+\n2\. .+$/);
    expect(example.match(/^---$/gm)).toHaveLength(3);
  });

  it.each(listTemplates())("示例在 $name 中通过复制预检，参考链接只有中文标题", ({ id }) => {
    const result = renderArticle({ markdown: example, templateId: id });
    expect(copyPreflightIssues(result.issues)).toEqual([]);
    expect(result.document.blocks.at(-2)?.type).toBe("divider");
    expect(result.document.blocks.at(-1)).toMatchObject({
      type: "references",
      title: "参考链接",
      items: [
        [{ text: "线路图", link: "https://example.com/map" }],
        [{ text: "时刻表", link: "https://example.com/timetable" }],
      ],
    });
    expect(result.sourceMap.at(-1)).toMatchObject({
      startLine: example.split("\n").indexOf("## 参考链接") + 1,
      endLine: example.split("\n").length,
    });
    for (const html of [result.previewHtml, result.html]) {
      expect(html).toContain(">参考链接</p>");
      expect(html).not.toContain("REFERENCES");
      expect(html).toContain('href="https://example.com/timetable"');
    }
  });
});
