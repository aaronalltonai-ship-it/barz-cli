import { spawn } from "child_process";

function runCopy(command: string, args: string[], text: string): Promise<boolean> {
  return new Promise((resolve) => {
    const proc = spawn(command, args);
    proc.on("error", () => resolve(false));
    proc.on("close", (code) => resolve(code === 0));
    if (proc.stdin) {
      proc.stdin.write(text || "");
      proc.stdin.end();
    }
  });
}

export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  const platform = process.platform;
  if (platform === "win32") {
    if (await runCopy("clip", [], text)) return true;
    return runCopy("powershell.exe", ["-NoProfile", "-Command", "Set-Clipboard -Value @'\n" + text + "\n'@"], text);
  }
  if (platform === "darwin") {
    return runCopy("pbcopy", [], text);
  }
  if (await runCopy("wl-copy", [], text)) return true;
  if (await runCopy("xclip", ["-selection", "clipboard"], text)) return true;
  if (await runCopy("xsel", ["--clipboard", "--input"], text)) return true;
  return false;
}
