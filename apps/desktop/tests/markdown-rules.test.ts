import { listTemplates, renderArticle } from "@wedraft/core";
import { copyPreflightIssues } from "@wedraft/validation";
import { describe, expect, it } from "vitest";

import { MARKDOWN_RULES_PROMPT as prompt } from "../src/markdown-rules.js";

describe("Markdown rules prompt", () => {
  it("要求回读并交付单个文件，不能在对话中续写或伪造下载链接", () => {
    expect(prompt).toMatch(/^请把最新的全文排成 WeDraft 可用的 Markdown，/);
    expect(prompt).toContain("可下载的 UTF-8 纯文本文件");
    expect(prompt).toContain("扩展名为 .md");
    expect(prompt).toContain("分段追加到同一个文件");
    expect(prompt).toContain("回读全文");
    expect(prompt).toContain("不要先在对话框输出正文");
    expect(prompt).toContain("只返回这一个文件的附件或真实下载链接");
    expect(prompt).toContain("不虚构下载链接");
    expect(prompt).not.toMatch(/~~~markdown|只能输出一个 Markdown 代码块|点击代码块/);
  });

  it("保留原文、图片和已有结构，禁止擅自拆段制表", () => {
    expect(prompt).toContain("只排版，不改稿");
    expect(prompt).toContain("第一行保留原文标题");
    expect(prompt).toContain("不得改写、删减、扩写、总结或补写");
    expect(prompt).toContain("普通金句只加粗");
    expect(prompt).toContain("**128亿元**");
    expect(prompt).toContain("> **原句**");
    expect(prompt).toContain("不把段落拆成列表");
    expect(prompt).toContain("只在原稿已有表格或我明确要求时使用 GFM 管道表格");
    expect(prompt).toContain("各行列数一致");
    expect(prompt).toContain("竖线写成“\\|”");
    expect(prompt).toContain('![原图片说明](图片地址 "图片来源：原来源")');
  });

  it("去掉旧章号再按位置编号，年份和小节层级保持不变", () => {
    expect(prompt).toContain("没有章节就不分章");
    expect(prompt).toContain("不补零、不跳号、不重号、不重置");
    expect(prompt).toContain("## 2. 2025 年的变化");
    expect(prompt).toContain("小节、列表和文末参考链接均不占用章号");
  });

  it("清除正文链接和引注，保留链接文字，文末去重但不截断", () => {
    expect(prompt).toContain("正文任何位置都不得保留超链接、裸网址、脚注标记或平台引用标记");
    expect(prompt).toContain("据年报披露");
    expect(prompt).toContain("正文只留“销量增加。”");
    expect(prompt).toContain("图片加载地址和代码内的字面网址保持原样");
    expect(prompt).toContain("完全相同的网址只列一次");
    expect(prompt).toContain("没有链接也没有参考条目时，省略整节及其分隔线");
    expect(prompt).not.toMatch(/## (?:references?|参考来源|参考资料)|1 至 10 条/i);
  });

  it("文末非 HTTP(S) 目标保留原值且不会形成不支持的链接", () => {
    expect(prompt).toContain("用行内代码保留原值");
    const result = renderArticle({
      markdown: "标题\n\n正文\n\n## 参考链接\n\n1. `#sec1`\n2. `/other`\n3. `contact@example.com`",
    });
    expect(copyPreflightIssues(result.issues)).toEqual([]);
    expect(result.html).not.toContain("href=");
    expect(result.plainText).toContain("1. #sec1\n2. /other\n3. contact@example.com");
  });

  const example = prompt.match(/【文件结构示例[^】]*】\n(.*?)\n\n【/s)?.[1] ?? "";

  it("给出含两章、无编号小节和独立文末列表的完整示例", () => {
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
