# b′ through PostgREST 12.0.2 (K-53, K-54, K-55)

Production's PostgREST is 12.0.2 (a4e00ff). Source: `chef/reads-20261209/postgrest-version-RESULT.json`, checked by `check_version.py`.

Everything here ran offline. PostgreSQL was a disposable instance over a Unix socket, PostgREST listened on 127.0.0.1 only, and the JWT secret was a throwaway made by each run.

## What is proven

### postgrest-test.sh (receipts postgrest-pg15.txt and postgrest-pg17.txt, both passed)

Every call goes through the real 12.0.2 binary as service_role on `POST /rpc`:

1. A function with no setting is cancelled at the authenticator's limit (57014). This is the 8 s case.
2. `ALTER FUNCTION … SET statement_timeout` lets the same function finish, for both a sql and a plpgsql function. 12.0.2 hoists the function's setting into the request's transaction.
3. A psql call is still cancelled. It has the same role chain but no hoisting, and a function's own SET cannot lift the caller's limit.
4. `RESET` brings the cancellation back.
5. A 500 ms function SET cancels at about 520 ms, earlier than the role's 1 s. The hoisted value is the one that applies.
6. 12.0.2 also applies the impersonated role's own setting. Where service_role has a limit, the function SET still wins over it.

### scale-rpc-test.sh with rpc_cases.py (receipts scale-rpc-pg15.txt and scale-rpc-pg17.txt)

These are E2's four calls (C1 input check, C2 readiness, C3 readiness, C4 input check) at production scale. The load is A-R1 v5's (sealed e7cbe764). Limits are scaled by the Dec 5 calibration of 34–116×.

- **Phase A:** RK′ plus v5 as built. All four calls are cancelled.
- **Phase B:** b′ alone. The function SET is 60 s scaled.
- **Phase C:** v6 with b′ inside, with a valid snapshot. E2's writes happen between the calls. Each call takes a few ms.
- **Phase D:** v6 with b′, after an input write has invalidated the snapshot. The calls compute, each capped by 60 s scaled.
  - At 116× the input check hits that cap.
  - The input check's production factor has never been measured. v4's 46 s read bounds it near 35×.
  - So the fallback path is proven for readiness only. For the input check it depends on that factor.

## Rebuilding the binary (the regression needs it; the scratch copies are deleted after the runs)

TJ approved this directly on Dec 9: install Rosetta 2, download the release, build libpq from source. Everything goes into scratch only.

1. **Rosetta 2:** `softwareupdate --install-rosetta --agree-to-license`.
2. **PostgREST:** download `https://github.com/PostgREST/postgrest/releases/download/v12.0.2/postgrest-v12.0.2-macos-x64.tar.xz`.
   - 2,511,384 bytes, sha256 `7b02779757f535c55c2d2ba466812c10e9a94664682440057d4d26827f6257f7`. The release publishes no checksum; this is the one recorded on Dec 9.
   - The extracted `postgrest` is x86_64, sha256 `daaba6a6356a3faee2fdccf229684f3d5a5b0054a93d2d0a68fed6479b1f23da`.
   - It links `/usr/local/opt/postgresql@14/lib/postgresql@14/libpq.5.dylib` (x86_64), which a Mac on Apple silicon does not have.
3. **libpq for x86_64:** download `https://ftp.postgresql.org/pub/source/v15.19/postgresql-15.19.tar.bz2`.
   - sha256 `e1a64a87a46b825b88c082e4518161a47aab53c45694964f8ba1df28f7859f89`, which equals the published `.sha256`.
   - Build:

     ```bash
     CC="clang -arch x86_64" CFLAGS=-O2 LDFLAGS="-arch x86_64" ./configure --host=x86_64-apple-darwin \
       --prefix=<dir>/inst --without-icu --without-readline --without-zlib --without-openssl --without-gssapi
     make -C src/interfaces/libpq -j8 && make -C src/interfaces/libpq install
     ```

   - On Dec 9 the resulting `libpq.5.15.dylib` had sha256 `e7579653e13b19f71f66989222f6fbc66ee32c9d213b5ec1a4fd293128fd61fb`. It embeds its install path, so a rebuild elsewhere may differ. libpq 15 keeps compatibility version 5, which the binary asks for.
4. **Check:** `DYLD_LIBRARY_PATH=<dir>/inst/lib ./postgrest --version` must print `PostgREST 12.0.2 (a4e00ff)`.
5. **Run:**

   ```bash
   PGBIN=… PGRST=<postgrest> PGRST_LIBPQ=<dir>/inst/lib bash postgrest-test.sh
   ```

   Then the same with `scale-rpc-test.sh <RK′ export>`. The scale test takes about 6 minutes for its load.
