// FORGE producer code individually verified to exclude third-party fantasy projection inputs (TJ, 2026-10-26).
// A run without a captured input snapshot is served only when its producer is listed here (see externalInputProof.ts):
//   - VERIFIED_FORGE_PRODUCER_CLOSURES: producer closure hashes the run writer stamps (forgeProducerIdentity.ts). A hash
//     names exact closure content, so every release that leaves the closure unchanged is the same verified producer
//     and any change needs its own verification. Admission and this file stay outside that closure
//     (scripts/forge-producer-closure.ts ADMISSION_MODULES), so listing a hash never changes it.
//   - VERIFIED_FORGE_RELEASES: exact commit SHAs, only for runs that predate stamping.
// Each entry needs its own receipt from `web/scripts/verify-forge-release-sha.ts`, which checks the whole FORGE run
// import closure, including seasonBootstrap, stages, queries, fallbacks and dynamic table sites. There is no range or
// "from this release on" rule.

export type VerifiedForgeRelease = {
  /** Exact full 40-character commit SHA, as the executing deployment records it in `forge_runs.git_sha`. */
  sha: string;
  /** Repository path of the verifier's JSON receipt and that receipt's sha256. */
  receipt: string;
  receiptSha256: string;
  verifierVersion: string;
  /** Hash of the verified import closure (each module's sha256 and path). */
  closureSha256: string;
  note: string;
};

export const VERIFIED_FORGE_RELEASES: readonly VerifiedForgeRelease[] = [
  {
    sha: "538100d41ee87e721d2764b694f7bac8c2f2bb34",
    receipt: "tasks/artifacts/forge-release-reverification-2026-11-16/538100d41ee87e721d2764b694f7bac8c2f2bb34.json",
    receiptSha256: "90225fc62d33bb70333c5d51eff1af42fe81a1a5750e8ff624d01a3cd346e123",
    verifierVersion: "forge-release-sha-verifier-v1",
    closureSha256: "4bf0fce7a4bf1e6ed7b5e8b28b8524836f4b6969adfe57e80ae373b2f847cbbb",
    note: "Production master release #385 (FORGE fantasy-table removal), 192-module closure, 0 findings.",
  },
];

export type VerifiedForgeProducerClosure = {
  /** The producer closure hash (`producerIdentity.closureSha256` in the receipt). */
  closureSha256: string;
  /** A commit whose tree reproduces this closure; the receipt verifies that commit (C7 R42 A1). */
  commit: string;
  receipt: string;
  receiptSha256: string;
  verifierVersion: string;
  note: string;
};

export const VERIFIED_FORGE_PRODUCER_CLOSURES: readonly VerifiedForgeProducerClosure[] = [
  // Not listed: 0e9876…4f8e4f (F1, 5a19f1def): its writer read the hash from an env var, so unbuilt code could stamp it
  // (C7 R40 V2); never deployed. 6613c9…0616: an uncommitted export that no commit reproduces (C7 R42 A1).
  {
    closureSha256: "4c06fd9e2b5a5d880f594cb2668b81eaa0c54553de525a73f477d4eebf909993",
    commit: "595ab13d9773808057b49cc3ed91d9eaca8ed317",
    receipt: "tasks/artifacts/forge-release-reverification-2026-11-16/595ab13d9773808057b49cc3ed91d9eaca8ed317.json",
    receiptSha256: "e667e997c25f7a42303306300b615b5c2cd929d8244f798793d2db499288d76f",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "Build-only stamp (C7 R40 V2) and Astra F4, commit 595ab13d9: 193-module closure, 0 findings.",
  },
  {
    closureSha256: "c1f0129aca9b2520cbd922cf81c292661b1499fa50b024f76ca6283d362cc4aa",
    commit: "6fb1812c19ecd182e895b3708296018bc842fcf0",
    receipt: "tasks/artifacts/forge-release-reverification-2026-11-16/6fb1812c19ecd182e895b3708296018bc842fcf0.json",
    receiptSha256: "c7cdd13c533a3420fcc446b5ad35b0a90348bf22bcc93426a484d50f94888737",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "Release candidate: reserve pass (074694095) and C7 R42 fixes, commit 6fb1812c1: 194-module closure, 0 findings.",
  },
  {
    closureSha256: "87edd78f5dfa96eded8a32927ef184d9266995edf52f395cf5ac6b8565c64f97",
    commit: "5aa9ba5e0e9e86abf515fd7a30db441f6f5b1592",
    receipt: "tasks/artifacts/forge-release-reverification-2026-11-16/5aa9ba5e0e9e86abf515fd7a30db441f6f5b1592.json",
    receiptSha256: "a9af7a57828fa5630ac41de5badd58cc351b1da52dd06c51a6c1c5877a5411e6",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "Release candidate: week-ahead pipeline projection (08e583311), commit 5aa9ba5e0: 194-module closure, 0 findings.",
  },
  {
    closureSha256: "5644e3fdb1e230e0a063a27b52519cc8e70b88272e92f27ca5aadc8f53d1dea4",
    commit: "02153acbaf1ed02c0c294ba14a75e8af195354f3",
    receipt: "tasks/artifacts/forge-release-reverification-2026-11-16/02153acbaf1ed02c0c294ba14a75e8af195354f3.json",
    receiptSha256: "27e6438a090393abe5c5e823be405163aefdb491fcbb63756821a6a62ec64f09",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "Release candidate: days-ahead preflight anchoring, commit 02153acba: 194-module closure, 0 findings.",
  },
  {
    closureSha256: "bf23edfea5b5c9301fcedd2b5c3fa86016ceecd86d1d2d49c0a6d6c687e7ab3b",
    commit: "eff1b377ae8c831705710758979cc67e9d38846b",
    receipt: "tasks/artifacts/forge-release-reverification-2026-11-16/eff1b377ae8c831705710758979cc67e9d38846b.json",
    receiptSha256: "c838864f1cd71947ca1893a62e83a06b1074878029d115cb44af2c615730d05c",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "P1 release: RSO bridge labelled conservative 0 (bridgeForecastWire.ts), commit eff1b377a: 194-module closure, 0 findings.",
  },
  {
    closureSha256: "f87dd7079506915fbdb9602d35c3a97270865ae0f4b8813c4456d6d09e96dc92",
    commit: "f17bea20d8caa2b6268c318bdb2152d7e2a3b57d",
    receipt: "tasks/artifacts/forge-release-reverification-2026-11-16/f17bea20d8caa2b6268c318bdb2152d7e2a3b57d.json",
    receiptSha256: "2135fa926d39b283545dbaea09632f83d56b4b3e9d589f684c5e9ed635a9370f",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "Released PR #402 PP/IFTTT producer closure, commit f17bea20d: 195-module closure, 0 findings. This does not grant native forecast-use approval.",
  },
  {
    closureSha256: "ec5bdab6593f58ec19ad9b250fb645aa377616542e98205150e22f085914968c",
    commit: "c3897d3273ca46ea25a9f2737f09c835e5ec7325",
    receipt: "tasks/artifacts/forge-release-reverification-2026-11-16/c3897d3273ca46ea25a9f2737f09c835e5ec7325.json",
    receiptSha256: "18fe295b0404114b376a28fe695317ba61b47335136a439cd4c9df5c09cc545e",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "RSO issued-method lineage and retained participation replay, commit c3897d327: 195-module closure, 0 findings.",
  },
  {
    closureSha256: "abb563452f17dbcd802a5debd8af86425a01775bf2fb9693c9a14fb9f468f454",
    commit: "c09aa95ace52f8da26ef9ee1b2e635dc0245f201",
    receipt: "tasks/artifacts/forge-release-reverification-2026-11-16/c09aa95ace52f8da26ef9ee1b2e635dc0245f201.json",
    receiptSha256: "63e456a3daefaff918fd6d4a84e6e5e7ef2d20f4fdc5a335f304fa9a4c88b15a",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "Nov 7 deployed producer: 195-module exact commit closure, 0 findings; matches the stored production invocation stamp. Exclusion proof only, not forecast-quality or native-use approval.",
  },
  {
    closureSha256: "2676c5366cfc08fa7aaec4a1d4369e6f51caf3018bf2fca3f7d358faceb5c746",
    commit: "d9fcc711e12d2902cd6b646ce38888a43e606f2b",
    receipt: "tasks/artifacts/forge-release-reverification-2026-11-16/d9fcc711e12d2902cd6b646ce38888a43e606f2b.json",
    receiptSha256: "5368ce4be0461c0e7954919182c4e47f1c7272b244dcc0991dd8ea8787b3ec07",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "Isolated cron repair producer: current-team goalie priors and exact-run calibration proof, 195-module commit closure, 0 findings. Exclusion proof only, not forecast-quality or native-use approval.",
  },
  {
    closureSha256: "9b1821fff8b64983f5e28c572a054cdc7d49f2a320b8e2e18dec514e4ad4c219",
    commit: "a5816ce6d1eeeba4b7213d1f66c96025f0b5818e",
    receipt: "tasks/artifacts/forge-release-reverification-2026-11-16/a5816ce6d1eeeba4b7213d1f66c96025f0b5818e.json",
    receiptSha256: "32908a3608b9b401d5ef646ad1314aa5fc83d4c38e84e4bdaeb7f3f1ad584d65",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "Release #423 producer: 199-module exact commit closure, 0 findings; matches the seven Nov 9-issued h1 runs. Exclusion proof only, not forecast-quality or native-use approval.",
  },
  {
    closureSha256: "ce9cdbc7dc5c9afb0c09580b090ba7fcbfb984f126442361e2a6e06411a99420",
    commit: "d66408de3a0d1ccea1daaadfce8a3a9ae20cb680",
    receipt: "tasks/artifacts/forge-release-reverification-2026-11-16/d66408de3a0d1ccea1daaadfce8a3a9ae20cb680.json",
    receiptSha256: "43b16ddf85cf5ea7016c4209d51cdd28b07b9439cef72891550f000205115487",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "Release #425 producer: 199-module exact commit closure, 0 findings; producer modules unchanged in #426. Exclusion proof only, not forecast-quality or native-use approval.",
  },
  {
    closureSha256: "dfab4f52f55d0f67bd16d613df000a794e4280611719c5d0e8daedf712479da6",
    commit: "6c7f78154b49fca56a807a61dd0628b1b861d8ca",
    receipt: "tasks/artifacts/forge-release-reverification-2026-11-16/6c7f78154b49fca56a807a61dd0628b1b861d8ca.json",
    receiptSha256: "e32bb5d5d3179959bb5079b47797b6dab50d4dbe44442de0025a67bce7d66d78",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "Goalie Grid and Start Chart coverage-label source candidate: 229-module exact commit closure, 0 findings. Includes the released DRM fixes; released historical dependencies retained. Exclusion proof only, not deployment, probability qualification or native-use approval.",
  },
  {
    closureSha256: "ee5581d901975dd5701c76ecc58e715b396b449bdb50e05360c571f3f3de710b",
    commit: "e1ab46318ec9c6797deb94ac1aa23d68f5672f26",
    receipt: "tasks/artifacts/forge-release-reverification-2026-11-16/e1ab46318ec9c6797deb94ac1aa23d68f5672f26.json",
    receiptSha256: "88f60f0be2d8cd1c1865a622c9180116286c314aaf6c46932b1e8aa7bf43e681",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "Producer of the seven Nov 13-issued daily runs (as_of 11-13..11-19): 230-module exact commit closure, 0 findings; matches their stored invocation stamps. Exclusion proof only, not forecast-quality or native-use approval.",
  },
  {
    closureSha256: "9944628e4582609bdff1c75ede8958a9bcddbd3be794b4212bdf7a3df3aa4ec0",
    commit: "5c42cb14fb4e4ef1ff1cdaf64db1c668319b019c",
    receipt: "tasks/artifacts/forge-release-reverification-2026-11-16/5c42cb14fb4e4ef1ff1cdaf64db1c668319b019c.json",
    receiptSha256: "c4f44e16afcba696938cdc16cbfd0cfd62a6e5668856f205a7f16642fb0e5342",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "Release #454 producer (production since 2026-11-16): 239-module exact commit closure, 0 findings with the reviewed pregame-capture transport site. Exclusion proof only, not forecast-quality or native-use approval.",
  },
  {
    closureSha256: "a6a3bb7ada63d3876ca01303ecf51b90c29d0d310e2910a04c0ee0140dc5f451",
    commit: "43e9dcdcf801f862767527cb0edc891f62981c68",
    receipt: "tasks/artifacts/forge-release-reverification-2026-11-16/43e9dcdcf801f862767527cb0edc891f62981c68.json",
    receiptSha256: "15676f4fdfecd85019ecab2afe3fa86998bf0683e9542b407f46199884b737fd",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "2026-11-16 audit release producer (pipeline C2, H1/M5, M4, L2; production build gate; read paths): 239-module exact commit closure, 0 findings. Exclusion proof only, not forecast-quality or native-use approval.",
  },  {
    closureSha256: "78655939ef3fcdb47a12c2388644b96a7015f49c2327cac00ddbd8a050dfd6e9",
    commit: "bb8693f19d5ac35e48a2a04595cf084b1abc27e6",
    receipt: "tasks/artifacts/forge-sandbox-publish-2026-11-19/bb8693f19d5ac35e48a2a04595cf084b1abc27e6.json",
    receiptSha256: "44cdf77b865ffe17e349ea5e039d1436128ab2921bd6bb4e3553b2a43723654e",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "2026-11-19 sandbox publication candidate (forgeEnvScope, pregame publication compute, replay guard): 242-module exact commit closure, 0 findings. Exclusion proof only, not forecast-quality or native-use approval.",
  },
  {
    closureSha256: "ca6534eb2c1c8352ad75a0be0d304abd0ffc524bebc380cd3b4644ed4fed1704",
    commit: "6c4e00f05d21884e7eb0d2e734abe8c817d92d44",
    receipt: "tasks/artifacts/forge-live-release-2026-11-19/6c4e00f05d21884e7eb0d2e734abe8c817d92d44.json",
    receiptSha256: "6622a728d61174bdbb790a099293ad42a38ce5c12c56b5cda769014b6fd81f9c",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "2026-11-19 live pregame release (game-scoped live capture/publish routes, verifier-gated publication, pregame displacement fence): 243-module exact commit closure, 0 findings. Exclusion proof only, not forecast-quality or native-use approval.",
  },
  {
    closureSha256: "5efee60291d0938ca631b6e92c4d0c1fb8f94a27ab0aafd5dc94ad52c5df0b68",
    commit: "00dc848156931863869c3a0828ef06f45b28bf9d",
    receipt: "tasks/artifacts/forge-live-release-2026-11-19/00dc848156931863869c3a0828ef06f45b28bf9d.json",
    receiptSha256: "b62d65230eb209139e0303cd84cc542d2405785e840923682174ac73f3f09e4d",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "2026-11-19 live pregame release with the rolling-lookback fix (2026020357 capture defect): 243-module exact commit closure, 0 findings. Exclusion proof only, not forecast-quality or native-use approval.",
  },
  {
    closureSha256: "d633c57257cfd34e78e2ed4680bbdb86ccc363374dddf0f6eb48db833c921be4",
    commit: "cf0cb680ec1e381c3edc4a2d4059534b93c0b2cc",
    receipt: "tasks/artifacts/forge-independent-prod-2026-11-20/cf0cb680ec1e381c3edc4a2d4059534b93c0b2cc.json",
    receiptSha256: "d556cc33e13163fff3b68adeb6eba116ee408bce95b6d725a1a446010b01b5b2",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "November 20 upstream skater repair. The verifier found no excluded projection inputs in the 243-module producer closure.",
  },
  {
    closureSha256: "cdf87b73d436f83841e0af9d70fa1bd58df13236e2a1abdb74495eb912a43540",
    commit: "7a13f65c071889f9bff650f10cb61f672ecd6ec7",
    receipt: "tasks/artifacts/forge-rolling-writer-guard-2026-11-20/7a13f65c071889f9bff650f10cb61f672ecd6ec7.json",
    receiptSha256: "135f3e3ba92a720f3f8b71bdc79c5e15e4c325090dae0ac4a9ec1142b97716c4",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "November 20 rolling writer game-identity guard. The verifier found no excluded projection inputs in the 243-module producer closure.",
  },
  {
    closureSha256: "0446100e09f468bc061dbc7049ddc1fddec54237a617d7e63ca4835a66b48223",
    commit: "e2f8c6bc9fb79894ee61df70bf7377166559f467",
    receipt: "tasks/artifacts/forge-daily-offday-2026-11-21/e2f8c6bc9fb79894ee61df70bf7377166559f467.json",
    receiptSha256: "9f4a1c967f61cff9112bb1a21a39edcccda5dab507ad832ca21d0f4b2276db6b",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "November 21 daily NST off-day verification. The verifier found no excluded projection inputs in the 243-module producer closure.",
  },
  {
    closureSha256: "7ee3612e5965a7cb35b20ef6d65c68808c05c011001cdcc8b9dd15100924eccf",
    commit: "c2c46ceae3a97aa7cbfa87acf51fbe4edf52dac9",
    receipt: "tasks/artifacts/forge-master-registration-2026-11-22/c2c46ceae3a97aa7cbfa87acf51fbe4edf52dac9.json",
    receiptSha256: "96eaa4ce89e553f8a919d0dd58aa3428256b93f21bad3c606e6e43085352fd21",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "November 22 master after October branch (#464), including the Rankings readiness writers. The verifier found no excluded projection inputs in the 243-module producer closure.",
  },
  {
    closureSha256: "af8b8d11e6d4b77f620d4d356b8ee6d504a5e2d4cf9e08bd975e15a1b80e8723",
    commit: "16971845574240e139212e82a9b17ef12db66e34",
    receipt: "tasks/artifacts/wgo-handoff-fix-2026-11-22/16971845574240e139212e82a9b17ef12db66e34.json",
    receiptSha256: "656bc85abe908dbfa19efbfce21d82a0812b840b0abb974c11a6b0966b9bfbb5",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "November 22 standalone WGO readiness gate with row digests, on a9e08f854 (master with #464 and its 7ee3612e registration). The verifier found no excluded projection inputs in the 244-module producer closure.",
  },  {
    closureSha256: "3611475f4de94896916aaf394dcbb23b004097a85ed6914f743056db6e3b74ad",
    commit: "24cbe90af57046e1c7ef456102e508abbafa0d3b",
    receipt: "tasks/artifacts/rso-release-candidate-2026-11-22/24cbe90af57046e1c7ef456102e508abbafa0d3b.json",
    receiptSha256: "c4072ae14aac635df0a394d2f4d70836b40dcff95eda525b3df01cd53cffba3d",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "November 22 RSO release candidate on ebfdf1cd2: the Detailed participation overlay plus the RSO identity fix (review catalog outside the closure, model identity v2 keyed to the closure). The verifier found no excluded projection inputs in the 244-module producer closure.",
  },  {
    closureSha256: "23af25d3f3f534d5e8ce09de44c916ed8ba778bd080395486ec4dfb2500f5b27",
    commit: "88cef60ed9e12335fc68b8cf05ea65e57caf51b5",
    receipt: "tasks/artifacts/forge-preflight-timeout-2026-11-23/88cef60ed9e12335fc68b8cf05ea65e57caf51b5.json",
    receiptSha256: "a32accf8d4d928978b119a4417fbaec3d6694686ba1a77dee42008cb51528cb9",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "November 23 preflight-timeout fix on 699e90b7d: the pipeline's budget and child deadlines count from request arrival, the off-season gate is bounded at 5 s, and a late start records a retryable stop with no stage row. The verifier found no excluded projection inputs in the 244-module producer closure.",
  },
  {
    closureSha256: "6ae6bf1092a3c21e650c862d7d7c5f1c14327d678fd84044ceede48cc8dd7ebb",
    commit: "65e0291906f9fb3a6933d8db9ace560371dcdee9",
    receipt: "tasks/artifacts/projection-table-audit-2026-10-26/release-verification/65e0291906f9fb3a6933d8db9ace560371dcdee9.json",
    receiptSha256: "27df4d5c37fe04387bf5ef2653413a0747b4545815739acba97aa1566a35d544",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "November 23 lines, news and tweet-intake release on 65e029190 (master 7db94da1d merged with octoberBranch): source-dated goalie start reports, explicit PP unit numbers and reported club roster moves. The verifier found no excluded projection inputs in the 244-module producer closure.",
  },
  {
    closureSha256: "fbd0b9da0dcf23badd0ee5cca2f6141833c8732452f043e986f96a22e2872c0e",
    commit: "e1c078506c51c5cd24b1b2ce6091a6ad7388bc83",
    receipt: "tasks/artifacts/projection-table-audit-2026-10-26/release-verification/e1c078506c51c5cd24b1b2ce6091a6ad7388bc83.json",
    receiptSha256: "ee89d44bed8f76f8b0dd2c7fc122071396d2719f573b4b2c5fe11e1c75ccac24",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "November 25 projection-math fixes, rebuilt November 26 on e1c078506 (master 7b9493a91 plus the clean rebase of the November 16 lane): H4 caps an incomplete skater pool at its lineup share, M3 counts dressed skaters without a current roster row, L1 checks each team's previous game for stored PBP. The verifier found no excluded projection inputs in the 244-module producer closure.",
  },
  {
    closureSha256: "75a49fed27cbbfb6d7c635ba112f1f6f5fc3e132939943a7c56abc3b9b136496",
    commit: "5e8ba0e28b642fb7e54676cfe5a1de7625e968f2",
    receipt: "tasks/artifacts/projection-table-audit-2026-10-26/release-verification/5e8ba0e28b642fb7e54676cfe5a1de7625e968f2.json",
    receiptSha256: "e8a451e8ccfbeac6558b792f85055bafc14fcd87dc49bf54c3e512c9095d2fcc",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "November 25 combined release, rebuilt November 26 on 5e8ba0e28: the projection-math fixes (e1c078506, closure fbd0b9da) plus the projection-accuracy fix (rebase of 579e79c91: exact forge_goalie_game appearances and qualified wgo_goalie_stats decisions). The verifier found no excluded projection inputs in the 244-module producer closure.",
  },
  {
    closureSha256: "7cf8e3e25442eec42e9bd994f920bc119588afd422e4529db631801da87bf3c2",
    commit: "5979aceebe5729b24b27685a5c31d3712208f832",
    receipt: "tasks/artifacts/projection-table-audit-2026-10-26/release-verification/5979aceebe5729b24b27685a5c31d3712208f832.json",
    receiptSha256: "f1f8ab226f8aebbb454acd2b6c33a0d41061bbacf8d4df8707cdff610cbfd899",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "November 26 shift corroboration on d2a484e74: a non-empty shiftcharts feed whose only defects are clock/duration mismatch rows (covered, or for a player with boxscore TOI 00:00) and exact duplicate intervals is stored as the strict htmlreports envelope when the HTML report and boxscore corroborate it, by both shift writers (new nhlShiftCorroboration.mjs). The verifier found no excluded projection inputs in the 245-module producer closure.",
  },
  {
    closureSha256: "16a9dd31fafccf645f77e36c85ea0e316ecf7fd239ffba88195f2dd26079d11e",
    commit: "d9232374cc0cf42e840fce336ffbd4b5b9df5a4b",
    receipt: "tasks/artifacts/projection-table-audit-2026-10-26/release-verification/d9232374cc0cf42e840fce336ffbd4b5b9df5a4b.json",
    receiptSha256: "a5a6205fcdc3da43b8525eeede6949eccf40292ac4f8a7c1272224ef7fe0f065",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "Daily FORGE rolling recompute and WGO readiness fixes. The verifier found no excluded inputs in the 245-module producer closure.",
  },
  {
    closureSha256: "04f996f87f9c497ef182aec815269280e2ab46b46042a626c4f55b5874e1504d",
    commit: "7f0b1cd836fcbcce7e579fb110c0fbc63be08e6d",
    receipt: "tasks/artifacts/forge-release-reverification-2026-11-16/7f0b1cd836fcbcce7e579fb110c0fbc63be08e6d.json",
    receiptSha256: "d258ef200cd911d59404dcf1368a36f410a0037b1038d57ca86f3344cc4ec0c9",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "Post-S2G release on 023b3ed1: FORGE D4 (an empty derived-v2 queue reports an intentional skip, af96c06c2) with D3, BLSH dispatch attribution, the WiGO pilot route and the Window Z index migration. The verifier found no excluded projection inputs in the 245-module producer closure.",
  },
  {
    closureSha256: "5be7537cb914f3de62d9cec3785d616378b0cb2b8348b151c765e1124bacfc85",
    commit: "abf64898755efbd77d74ea2b8d6e5047fa0c0680",
    receipt: "tasks/artifacts/forge-release-reverification-2026-11-16/abf64898755efbd77d74ea2b8d6e5047fa0c0680.json",
    receiptSha256: "9e216c42435360c626317070812aafab384ac05a96c8951be8c1a1ea4dd5254a",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "K1 A-R0 on R′ 40e8ce1d: K1's E-R1 rolling-writer stamp headers and previous-day carry-forward (capped at the 10:05–10:15Z slots) change four rolling-pipeline modules (rollingForgePipelineRunState, fetchRollingPlayerAverages, run-rolling-forge-pipeline, update-rolling-player-averages), and the atomic ranking pair, the Comparison matrix fix and the one-time re-baseline code ship alongside, outside the producer closure. The verifier found no excluded projection inputs in the 245-module producer closure.",
  },
  {
    closureSha256: "b9c05b0e23740ba3cebb0bcae337e5d40a1be92af83edff48209f85f47cedd44",
    commit: "a15a303087e5848a85e58742c42e682a2515c659",
    receipt: "tasks/artifacts/projection-table-audit-2026-10-26/release-verification/a15a303087e5848a85e58742c42e682a2515c659.json",
    receiptSha256: "a2a74dc55e98bff56c7356cb7e97a4f803b096a33ce3fd7aa2586c51c9a95a23",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "Player Alias pending-queue pilot on S2G. The identity resolver and admin middleware changed in the 245-module producer. The verifier found no excluded projection inputs.",
  },
  {
    closureSha256: "2c18f72f061adb25e80f9800291eb2978d845e8d1bac723d0f72ccb2673365fc",
    commit: "c42b9ee758f68d0856fca19b5d785389bb1db6ca",
    receipt: "tasks/artifacts/projection-table-audit-2026-10-26/release-verification/c42b9ee758f68d0856fca19b5d785389bb1db6ca.json",
    receiptSha256: "0a97b50e327eb03354099ad94911e2f6bf97e0eb18541ef4ad8801f134f0dbc1",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "Player Alias pending-queue pilot on release 40e8ce1d. The verifier found no excluded projection inputs in the combined 245-module producer.",
  },
  {
    closureSha256: "f96106cd4c6a6c7583b694546bfca6cd53cb7f3b1a3cb2c0e12ac40ad602ef7b",
    commit: "bb32ea7b003724735477019826a3017fef5dc581",
    receipt: "tasks/artifacts/projection-table-audit-2026-10-26/release-verification/bb32ea7b003724735477019826a3017fef5dc581.json",
    receiptSha256: "c4d2a7c567f7cb64b2d2627b031e7e969da3985697f0ff37361a3e4cd00f1e3a",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "Player Alias pending queue (ee4fa7b0, pilot off) merged onto O9 ada8ad8f (RK′ 38485851 plus the FORGE served-capture release). The verifier found no excluded projection inputs in the combined 245-module producer.",
  },
  {
    closureSha256: "25a39cb57d549184dd063bb86feaeecf1b0c3defea0431ac94a8cbfdfbf1d3bf",
    commit: "1f76b778de1752bda42ddbba6b67ad498d360179",
    receipt: "tasks/artifacts/forge-release-reverification-2026-11-16/1f76b778de1752bda42ddbba6b67ad498d360179.json",
    receiptSha256: "98107c8c17040e88ed880c00f752559be925d3e4a86abb25527e7a3559919bb0",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "Save fix on c0f0e96b (a86e5f619 cherry-picked): saved contribution inputs and participation accept the NHL schedule date (Decision 127), which changes one producer-closure module, lib/in-season/workspaceSchema.ts. The verifier found no excluded projection inputs in the 245-module producer closure.",
  },
  {
    closureSha256: "0023d6b69de01d128e9947515c6d368319056759e16c61db00b1b98287bbbbe4",
    commit: "4bcf3bb848a9e45528aaba6bd8687948a71e11e4",
    receipt: "tasks/artifacts/forge-release-reverification-2026-11-16/4bcf3bb848a9e45528aaba6bd8687948a71e11e4.json",
    receiptSha256: "6322e2e0217182945086fa9905f95e5d5fe6ec2315c7374c7f7aba222196dee4",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "RSO league settings and the RSO restyle on SFR′ 6dd4b8e2 (octoberBranch RSO surface merged three-way): changes five producer-closure modules, lib/in-season/workspaceSchema.ts, lib/rosterScheduleData/bridgeForecastWire.ts, lib/rosterScheduleData/planningDataTransport.ts, lib/rosterScheduleOptimizer/currentPlanningRead.ts and lib/rosterScheduleOptimizer/planningTypes.ts. The verifier found no excluded projection inputs in the 245-module producer.",
  },
  {
    closureSha256: "98ac090545e3d625224f9b0ce0e8fff9d5ad8331e9e0b16de5b4978316724c88",
    commit: "e0925b7ce8e2c6732fe00ffc03a9f87f0920d616",
    receipt: "tasks/artifacts/forge-release-reverification-2026-11-16/e0925b7ce8e2c6732fe00ffc03a9f87f0920d616.json",
    receiptSha256: "8c116780c9d0319c9d94ee7a0557a85e41bfef6a22ec983f371bc05e90e76cfb",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "October release preparation on the Sunday RSO base, carrying the upstream shadow-capture change and the serving News, Alias and Lines writers. The verifier found no excluded inputs across 245 producer modules.",
  },
  {
    closureSha256: "07a35b02aae3ac6ee3034305466668994cb5f6e3c1d303e9846a20341e6bfd19",
    commit: "735973d170dfdce62498680b07fa8259c0245b7d",
    receipt: "tasks/artifacts/forge-release-reverification-2026-11-16/735973d170dfdce62498680b07fa8259c0245b7d.json",
    receiptSha256: "ba79323f0bc8a3daaefd9f85f06f20d461d8145e73d1e0a22c955355cb3083fd",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "Front Office planning changes the RSO current planning read. The exact release verifier cleared all 245 producer modules.",
  },
  {
    closureSha256: "120f84bc5df7ef5c1a26a199f9289fff0692f91cb55e741a587c88b621dcaea0",
    commit: "0ffad9a2da7f125b60dca1e9902fb04cf57d506c",
    receipt: "tasks/artifacts/forge-release-reverification-2026-11-16/0ffad9a2da7f125b60dca1e9902fb04cf57d506c.json",
    receiptSha256: "9b8f83a1c019441be2abe80833e9f73090e1dc1c7d2832d910ef19e1d9661ca6",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "Goalie priors and the WGO jobs ask NHL in its canonical stats filter form, failed NHL reads fail loudly (the 2026-12-17 refusals), and RSO opens on the current week. The exact release verifier cleared all 245 producer modules.",
  },
  {
    closureSha256: "0e824a04cde358e8360cd8b54b544e0c8d7bddb33a59ddd7047de7c040fda981",
    commit: "f5031df564a56e01f8358a776da96adb1794f7b2",
    receipt: "tasks/artifacts/forge-release-reverification-2026-11-16/f5031df564a56e01f8358a776da96adb1794f7b2.json",
    receiptSha256: "d720831ac79d2244ff0a72a70ed6f3076c834b64556b5c1d519ecb4500b20b02",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "FORGE publication gate (editions built without fresh goalie inputs are held, never promoted, and RSO says so; FORGE 207, 2026-12-19; TJ #197) with the RSO frozen-row read (TJ #241). The exact release verifier cleared all 246 producer modules.",
  },
  {
    closureSha256: "33c650f06adbdb612b1235c7620c406ef2bd1deebb5017f35f9b3d472f04de68",
    commit: "b0243b0b4ddc34c4128cb81c73a14da66031a96d",
    receipt: "tasks/artifacts/forge-release-reverification-2026-11-16/b0243b0b4ddc34c4128cb81c73a14da66031a96d.json",
    receiptSha256: "74a778629e0df4a3102b0966b17aa71d9ac6a355b428a36dbd404f115f095fbf",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "RSO names a held FORGE edition at once (the held state and its time in planningTypes and the strict planning transport), instead of when its last good edition turns 30 h old. The exact release verifier cleared all 246 producer modules.",
  },
  {
    closureSha256: "25dfb8f847275f0430cc70196021b624885b0f41d6efdc333a099aeda0fc9ff1",
    commit: "4af90ffb36a32fce5c1ce16938a5690ed038e7ed",
    receipt: "tasks/artifacts/forge-release-reverification-2026-11-16/4af90ffb36a32fce5c1ce16938a5690ed038e7ed.json",
    receiptSha256: "e466acb078c180ac82a4c9234e6720c6edbee73ebea13602654cf18db292b5aa",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "RSO's FORGE edition states add pending, failed and unknown (planningTypes and the strict planning transport), so a failed or late failed-run read claims neither held nor current. The exact release verifier cleared all 246 producer modules.",
  },
  {
    closureSha256: "219b3c146c2b2eb1ab8a69ab7c4f655d08b6faba35c9fb69d5278261869e25a4",
    commit: "1db6d32cd67a02cf1198bff5222dcd934bacbd8d",
    receipt: "tasks/artifacts/forge-release-reverification-2026-11-16/1db6d32cd67a02cf1198bff5222dcd934bacbd8d.json",
    receiptSha256: "350852123f133d0acfa21ac11a63127658f0c216ee78013836215e70d52a0adc",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "RSO Superstyle pass (goalie forfeit and the Yahoo goalie and adds inputs) and the Best Fit label, restacked on 75b7b414 without the session diaries and with the CategoryGains apostrophe escaped (the RSO held-edition read). The exact release verifier cleared all 246 producer modules.",
  },
  {
    closureSha256: "ac6fab68e82e41bb811635b1e560fae4b0ccdef5663ebe3ac903f3c309b1f197",
    commit: "403d78dedd7fd78cf2609092cb17836c0dc61de6",
    receipt: "tasks/artifacts/forge-release-reverification-2026-11-16/403d78dedd7fd78cf2609092cb17836c0dc61de6.json",
    receiptSha256: "ae2213d456d8a5798f10befd422b72c6523769b18e0e14696ce8cfffec8217bb",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "Starter Board audit names failed capture sub-calls, timeouts and counts, and RSO contribution resolution looks up players and games once per call, restacked on e09fe131b. The exact release verifier cleared all 246 producer modules.",
  },
  {
    closureSha256: "9ebac815cf151ad9d5ddf5b8dee87021b95627eeacfaaa60a538876da7f970c4",
    commit: "68f60f2450a2eaa83328b89303147bc369ca9354",
    receipt: "tasks/artifacts/forge-release-reverification-2026-11-16/68f60f2450a2eaa83328b89303147bc369ca9354.json",
    receiptSha256: "cbfa3317620ac27e3409d91438aa5e863e9eecb5f6384bb77e8038f5a4a0e7c7",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "Rolling averages store how many of a season's games have known shot attempts, and accept a game's ice time that differs from the NHL's by up to 90 seconds, restacked on 4480e1a5c. The exact release verifier cleared all 247 producer modules.",
  },
  {
    closureSha256: "acea02f2ec0bf951fd1b6319768bbcd0665cd8ef1b36f3ca265017e59099e465",
    commit: "7f333f59df62a6e056b1953d78653ff985860143",
    receipt: "tasks/artifacts/forge-release-reverification-2026-11-16/7f333f59df62a6e056b1953d78653ff985860143.json",
    receiptSha256: "b8c3fddae387d6fdbb6cce2649899af18ae61c6853da14655746e2cfb2fce991",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "Valid repeated shift records compare exact JSON fields independent of storage key order, retaining strict content checks. The exact release verifier cleared all 247 producer modules.",
  },
  {
    closureSha256: "601543cdb0ecf54fa230559f241c984ca91fd96ee064424f92fe2a7ffadc112a",
    commit: "ccc2d1f8a4a5fad37eeee074bcd469bc1458d157",
    receipt: "tasks/artifacts/forge-release-reverification-2026-11-16/ccc2d1f8a4a5fad37eeee074bcd469bc1458d157.json",
    receiptSha256: "5a6118a05983ec09631cad294f30b5198eb19983b3662ed98a53aa6fe8c2c497",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "F-048 rejects malformed goalie history pages before publishing, replayed with the approved Fantrax settings-age and access-pause changes. The exact release verifier cleared all 247 producer modules.",
  },
  {
    closureSha256: "757561950a34ab64ff27f41bcc141a84eae33e2cd14d5a92aaa456c2b0e746c4",
    commit: "f31c2db35c5d07d66f8307d217a1482c41070d72",
    receipt: "tasks/artifacts/forge-release-reverification-2026-11-16/f31c2db35c5d07d66f8307d217a1482c41070d72.json",
    receiptSha256: "e8b5641add7c0ff5a8ff80f9f2f191f26e1297a7eabfc4c5223b7aeaa5698a5c",
    verifierVersion: "forge-release-sha-verifier-v1",
    note: "P65 stores short-window 5v5 shooting evidence; the current season's accepted printed-zero boundary is September 29 and compatible rounded positive ixG is recovered. The exact release verifier cleared all 247 producer modules.",
  },
];

const FULL_SHA = /^[0-9a-f]{40}$/, SHA256 = /^[0-9a-f]{64}$/;
const verified = new Map(VERIFIED_FORGE_RELEASES.map(release => [release.sha, release]));
const verifiedClosures = new Map(VERIFIED_FORGE_PRODUCER_CLOSURES.map(closure => [closure.closureSha256, closure]));

/** The verified producer closure a stamped hash names exactly. */
export function verifiedForgeProducerClosure(closureSha256: unknown): VerifiedForgeProducerClosure | null {
  return typeof closureSha256 === "string" && SHA256.test(closureSha256) ? verifiedClosures.get(closureSha256) ?? null : null;
}

/** The verified release a recorded SHA names exactly; short, prefixed, `local:`, mixed-case or unlisted SHAs never match. */
export function verifiedForgeRelease(gitSha: unknown): VerifiedForgeRelease | null {
  return typeof gitSha === "string" && FULL_SHA.test(gitSha) ? verified.get(gitSha) ?? null : null;
}
