// dmg 与 zip 都生成后，中间产物 dist/mac-arm64/<product>.app 就不再需要。它是完整的应用包，
// Spotlight 会把它索引进启动台，和 /Applications 里装的同名应用重复出现，所以只保留安装包。
// 这个钩子的 context 不带 arch，目录名由 electron-builder 按「平台名-架构」生成（如 mac-arm64），
// 这里按前缀扫描 dist/ 下以 mac- 开头的目录；Windows 的 win-unpacked 不受影响。
import { readdir, rm } from "node:fs/promises";
import { join } from "node:path";

export default async function afterAllArtifactBuild(context) {
  const entries = await readdir(context.outDir, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith("mac-")) continue;
    const appOutDir = join(context.outDir, entry.name);
    await rm(appOutDir, { recursive: true });
    console.log(`removed intermediate app bundle ${appOutDir}`);
  }
}
