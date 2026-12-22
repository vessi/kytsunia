import { describe, expect, it } from "vitest";
import { html, raw } from "../../../src/shell/web/html.js";

describe("html", () => {
  it("екранує підставлене і не чіпає вкладені шаблони", () => {
    const name = `<script>alert("x")</script>`;
    const out = html`<p>${name}</p>${html`<b>${"&"}</b>`}${raw("<i>ok</i>")}`;
    expect(out.value).toBe(
      "<p>&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;</p><b>&amp;</b><i>ok</i>",
    );
  });

  it("масиви склеює, null/false/undefined пропускає", () => {
    expect(html`${["a", html`<br>`, null, false, undefined, 1]}`.value).toBe("a<br>1");
  });

  it("екранує лапки в атрибутах", () => {
    expect(html`<a title="${`" onmouseover="x`}">`.value).toBe(
      '<a title="&quot; onmouseover=&quot;x">',
    );
  });
});
