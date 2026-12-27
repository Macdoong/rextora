import { spawn, spawnSync } from "node:child_process";
import ts from "typescript";

const compilerOptions: ts.CompilerOptions = {
  module: ts.ModuleKind.CommonJS,
  target: ts.ScriptTarget.ES2022,
  esModuleInterop: true,
  jsx: ts.JsxEmit.ReactJSX,
};

const childCompilerOptions = JSON.stringify(compilerOptions);

function childProgram(script: string): string {
  const result = ts.transpileModule(script, {
    compilerOptions,
    reportDiagnostics: true,
  });
  const errors = (result.diagnostics ?? []).filter(
    (diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error,
  );
  if (errors.length > 0) {
    throw new Error(
      errors
        .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"))
        .join("\n"),
    );
  }

  return `
const fs = require("node:fs");
const ts = require("typescript");
require.extensions[".ts"] = (module, filename) => {
  const source = fs.readFileSync(filename, "utf8");
  const output = ts.transpileModule(source, {
    compilerOptions: ${childCompilerOptions}
  }).outputText;
  module._compile(output, filename);
};
${result.outputText}
`;
}

export function runTypeScriptChildSync(
  script: string,
  options: { cwd: string; env?: NodeJS.ProcessEnv },
) {
  return spawnSync(process.execPath, ["-e", childProgram(script)], {
    ...options,
    encoding: "utf8",
  });
}

export function runTypeScriptChild(
  script: string,
  options: { cwd: string; env?: NodeJS.ProcessEnv },
): Promise<{ code: number; stdout: string; stderr: string }> {
  const child = spawn(process.execPath, ["-e", childProgram(script)], {
    ...options,
    stdio: ["ignore", "pipe", "pipe"],
  });

  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let resolved = false;
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.once("error", (error) => {
      if (resolved) return;
      resolved = true;
      resolve({ code: -1, stdout, stderr: `${stderr}${error.message}` });
    });
    child.once("close", (code) => {
      if (resolved) return;
      resolved = true;
      resolve({ code: code ?? -1, stdout, stderr });
    });
  });
}
