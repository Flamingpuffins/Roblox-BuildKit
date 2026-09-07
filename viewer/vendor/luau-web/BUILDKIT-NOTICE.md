# BuildKit runtime build

Bindings: luau-web 1.4.0, source `c027116ad475f593a8ee2fc63e53969c83515663` (xNasuni).
Runtime/compiler: Luau Interop `7be716561367fdb486e7f4b73c816a94249f4f30`, derived from Luau/Lua.
Toolchain: Emscripten 4.0.8. The runtime binaries are **custom builds**, not the unmodified npm distribution.

Both variants enable web/worker/node environments, start with 32 MiB WASM memory,
and allow growth up to 128 MiB. JSPI compiles the VM and executable with native
WASM exceptions; Asyncify uses its separate longjmp VM. These changes correct the
upstream worker-environment assertion, protected-call failures, and fixed-heap OOM.

`BUILD.json` records source pins, build flags, and SHA-256 checksums.
`licenses/` contains the Luau/Lua notices, package author attribution and declared
MIT terms, and the Emscripten, compiler-rt, musl, libc++, libc++abi, and libunwind
license texts from this toolchain. The binding package does not publish a separate
LICENSE file; its MIT declaration and author are retained in package.json.

## Rebuild

Check out the exact luau-web and luau-interop commits above. Activate Emscripten
4.0.8 and put CMake/Ninja on PATH. From BuildKit:

```
node scripts/vendor-react-runtime.mjs --web /path/to/luau-web --interop /path/to/luau-interop --emscripten /path/to/emsdk/upstream/emscripten
```

The script applies the documented CMake changes, builds both targets, copies the
binaries/notices, and regenerates BUILD.json. Review output diffs and rerun the
browser tests with `BUILDKIT_REACT_RUNTIME=jspi` and `asyncify`. The `--copy-built
true` option is for recording an already-built copy with the same source patches.

No UI Labs source or Roblox fonts are distributed. User scripts execute locally
inside disposable workers, not through a third-party execution service.
