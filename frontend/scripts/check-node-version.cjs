const [major, minor] = process.versions.node.split(".").map(Number);

if (!((major === 22 && minor >= 13) || major >= 24)) {
  console.error(
    `JanSahayak requires Node.js 22.13 or newer in the 22.x series, or Node.js 24 or newer. You are using ${process.version}. Upgrade Node.js, open a new terminal, and run pnpm install before trying again.`,
  );
  process.exit(1);
}
