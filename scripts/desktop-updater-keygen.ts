import { generateEd25519KeyPair } from "../apps/desktop/src/updater-crypto.ts";

const { publicKeyBase64, privateKeyBase64 } = generateEd25519KeyPair();

console.log("# Desktop updater Ed25519 key pair");

console.log("# 1) Save PRIVATE key to GitHub Actions Secret: NEKO_UPDATER_PRIVATE_KEY");

console.log(`NEKO_UPDATER_PRIVATE_KEY=${privateKeyBase64}`);

console.log("");

console.log("# 2) Commit PUBLIC key to apps/desktop/src/updater-key.ts (DEFAULT_UPDATER_PUBLIC_KEY):");

console.log(`DEFAULT_UPDATER_PUBLIC_KEY=${publicKeyBase64}`);
