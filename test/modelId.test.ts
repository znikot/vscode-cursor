import assert from "node:assert/strict";
import test from "node:test";
import { findAutoModelId, resolveAdvertisedFastModel, withFastParam } from "../src/chat/modelId.ts";

test("findAutoModelId selects the advertised Auto model", () => {
  assert.equal(
    findAutoModelId([
      { modelId: "grok-4.7", name: "Grok 4.7" },
      { modelId: "default[]", name: "Auto" },
    ]),
    "default[]",
  );
  assert.equal(
    findAutoModelId([
      { modelId: "composer-2.5", name: "Composer 2.5" },
      { modelId: "default", name: "default" },
    ]),
    "default",
  );
  assert.equal(findAutoModelId([{ modelId: "auto", name: "Automatic" }]), "auto");
  assert.equal(findAutoModelId([{ modelId: "grok-4.7", name: "Grok 4.7" }]), undefined);
});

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