import assert from "node:assert/strict";
import test from "node:test";
import { linkifyMentions } from "../src/webview/linkifyMentions.ts";

test("linkifyMentions skips mentions inside fenced and inline code", () => {
  const text = "See @src/a.ts:1 and `@src/ignored.ts:2`.\n\n```\n@src/in-fence.ts\n```";
  const out = linkifyMentions(text);
  assert.match(out, /\[(@src\/a\.ts:1)\]/);
  assert.ok(!out.includes("[@src/ignored.ts:2]"));
  assert.ok(!out.includes("[@src/in-fence.ts]"));
});