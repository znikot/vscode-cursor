import assert from "node:assert/strict";
import test from "node:test";
import { resolveAdvertisedFastModel, withFastParam } from "../src/chat/modelId.ts";

test("resolveAdvertisedFastModel picks an exact advertised id", () => {
  const available = [
    { modelId: "gpt-5[reasoning=medium,fast=false]" },
    { modelId: "gpt-5[reasoning=medium,fast=true]" },
  ];
  assert.equal(
    resolveAdvertisedFastModel("gpt-5[reasoning=medium,fast=true]", available, false),
    "gpt-5[reasoning=medium,fast=false]",
  );
  assert.equal(withFastParam("gpt-5[reasoning=medium,fast=false]", true), "gpt-5[reasoning=medium,fast=true]");
});