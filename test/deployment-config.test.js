import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { projectRoot } from "./helpers/http-fixture.js";

function readDeploymentFile(relativePath) {
  return fs.readFileSync(path.join(projectRoot, relativePath), "utf8");
}

function publicWebUrlPatch(kustomization) {
  return kustomization.match(
    /name: xiaoan-backend-config[\s\S]*?path: \/data\/PUBLIC_WEB_URL\s+value: (\S+)/
  )?.[1];
}

test("终端配对二维码使用各环境可访问的 Web 入口", () => {
  const dev = readDeploymentFile(
    "deploy/k8s/overlays/dev/kustomization.yaml"
  );
  const prod = readDeploymentFile(
    "deploy/k8s/overlays/prod/kustomization.yaml"
  );

  assert.equal(publicWebUrlPatch(dev), "http://xiaoan-dev.home.arpa");
  assert.equal(publicWebUrlPatch(prod), "http://192.168.1.66:8080");
});
