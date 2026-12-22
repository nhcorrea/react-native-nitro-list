## [3.1.0](https://github.com/[secure]/react-native-nitro-list/compare/v3.0.2...v3.1.0) (2026-12-22)

### ✨ Features

* **list:** add MVCP end anchor, createDataSource/useDataSource, and scrollToKey/cancelScroll ([ddf426f](https://github.com/[secure]/react-native-nitro-list/commit/ddf426fa19801a900226eb0ee1c6f2b778ae822c))

### 🐛 Bug Fixes

* **list:** pin origin slots during jump prewarm, opt-in MVCP end anchor, and fix CoastPacing hold clock ([04f49d8](https://github.com/[secure]/react-native-nitro-list/commit/04f49d8e5bb9d57df3730a3c0ea9d02b41492bcd))
* **native:** clip template chunk requests to uncovered gaps ([7c88b54](https://github.com/[secure]/react-native-nitro-list/commit/7c88b54fa2d82db2a16693b0a8e62338c51ed7ea))

### 💨 Performance Improvements

* **list:** prewarm destination windows before distant animated jumps ([d86eb4c](https://github.com/[secure]/react-native-nitro-list/commit/d86eb4c98cad7ec7f9d13da47b450971bc6d48ec))
* **native:** add C++ CoastPacing, contiguous coverage, and momentum-preserving preventBlanking ([c49daea](https://github.com/[secure]/react-native-nitro-list/commit/c49daeadf7a44d885c448a1db7cb9141889f8556))

## [3.0.2](https://github.com/nhcorrea/react-native-nitro-list/compare/v3.0.1...v3.0.2) (2026-12-15)

### Documentation

The npm page now loads the NitroList banner from the [documentation site](https://nitrolist.nhcorrea.com/) and links directly to the [quick start](https://nitrolist.nhcorrea.com/getting-started/quick-start/), [benchmarks](https://nitrolist.nhcorrea.com/benchmarks/) and [migration guide](https://nitrolist.nhcorrea.com/guides/upgrading-from-2x/). The library runtime and API are unchanged.

## [3.0.1](https://github.com/nhcorrea/react-native-nitro-list/compare/v3.0.0...v3.0.1) (2026-12-15)

### Maintenance

* Updated the npm package and narrowed the scope of the project cleanup command. The public API is unchanged.

## [3.0.0](https://github.com/nhcorrea/react-native-nitro-list/compare/v2.6.3...v3.0.0) (2026-12-15)

### ⚠ BREAKING CHANGES

* **template:** NitroList now exposes template primitives as static properties. TypeScript wrappers that cast `memo(NitroList)` to `typeof NitroList` must specialize the row type before memoization, for example `memo(NitroList<Post>)`. Rebuild the native app and update native template tests to target the cell instead of its child views.

### ✨ Features

* **babel:** add opt-in zero-dependency nativeTemplate compiler plugin ([52f5bff](https://github.com/nhcorrea/react-native-nitro-list/commit/52f5bffe9ba876979fafc9a2114f0d2da590dcfa))
* **core:** add C++ SparseLayoutCore piece tree and mutation engine ([c7bca5d](https://github.com/nhcorrea/react-native-nitro-list/commit/c7bca5d3b1b65fa2c25f0a6b96edf527a34ee038))
* **list:** add dataKey, viewPositionFallback, and 120hz dev warning ([8d0f3b7](https://github.com/nhcorrea/react-native-nitro-list/commit/8d0f3b7e2c2ac58c7130438431b9543b7221aeae))
* **list:** add hideItemsUntilMeasured and opt-in preventBlanking pacing ([4a1cf02](https://github.com/nhcorrea/react-native-nitro-list/commit/4a1cf0274f78d6e4ffc4a05466a1e4f06261baff))
* **list:** add NitroListDataSource incremental mutations and sparse lazy layout ([a60d452](https://github.com/nhcorrea/react-native-nitro-list/commit/a60d452f139294677f2a8cb531f29941cf8f462d))
* **native-template:** add CoreText 1-line, image clearing, and hardware bitmaps ([6ad450c](https://github.com/nhcorrea/react-native-nitro-list/commit/6ad450c09341745fbf5786eb89977b381725a95e))
* **template:** add /template primitives, Babel Compiler v2, autoIslands, and explain CLI ([3bcef19](https://github.com/nhcorrea/react-native-nitro-list/commit/3bcef19a43d42a101c26a818fd4ac0abee2143d7))
* **template:** add C++ template layout engine and Pillar 1 CSS, spans, gradient, and path parity ([899a4a6](https://github.com/nhcorrea/react-native-nitro-list/commit/899a4a6c3363586907ed614eb8e95e862a1952d8))
* **template:** add Hybrid Canvas + React Islands with lazy hydration and generation reset ([f71b085](https://github.com/nhcorrea/react-native-nitro-list/commit/f71b0854455cd30dbb95050579a5f9c95cc13510))
* **template:** add live field patching, native press feedback, numericRoll, and zero-race 100k jump upload ([a0e272c](https://github.com/nhcorrea/react-native-nitro-list/commit/a0e272ccf9464c7e0f89bae50965340196c09665))
* **template:** add native NLD1 binary canvas playback and custom node registry ([cce9a2c](https://github.com/nhcorrea/react-native-nitro-list/commit/cce9a2c154ce3180922b4846fc59ded33cb22a96))

### 🐛 Bug Fixes

* **core:** protect type means from zero samples and hidden 0x0 layouts ([d030ec2](https://github.com/nhcorrea/react-native-nitro-list/commit/d030ec27792975fbd81c67813ea3e7e69447f752))
* **list:** guard stale empty wakes and hide parked cells from a11y ([48f2ab6](https://github.com/nhcorrea/react-native-nitro-list/commit/48f2ab626cbec85168c293c124cf1292a1cf9def))
* **list:** keep maintainScrollAtEnd pinned when viewport shrinks ([0a0c3b0](https://github.com/nhcorrea/react-native-nitro-list/commit/0a0c3b092f2dfe18f90eec4d31c4005cd707eca2))
* **list:** preserve maintainScrollAtEnd and active slot state on in-place updates ([33951af](https://github.com/nhcorrea/react-native-nitro-list/commit/33951aff99f11dcf4f15496e709e84bdf5072624))
* **list:** preserve scroll targets and refresh native template windows ([36d3e49](https://github.com/nhcorrea/react-native-nitro-list/commit/36d3e49ac8dfe602c4b9ad23740344125c729c12))
* **list:** stabilize alignItemsAtEnd with maintainScrollAtEnd and prepends ([ac70414](https://github.com/nhcorrea/react-native-nitro-list/commit/ac704144a552690feae80643c2528bddcfb09bd9))
* **website:** hide duplicate light wordmark and keep hero animation at constant speed ([dbcc25f](https://github.com/nhcorrea/react-native-nitro-list/commit/dbcc25f3ac23645d61a8b444f9c948d17ca0ee19))

### 💨 Performance Improvements

* **core:** enable grid hysteresis, range window, and viewport guard ([3ba322e](https://github.com/nhcorrea/react-native-nitro-list/commit/3ba322e928bfc13fe3e0faf9a4173a1079c3589d))
* **core:** keep exact drawDistance budget during jsSlow stalls to avoid mid-fling mounts ([81efcf3](https://github.com/nhcorrea/react-native-nitro-list/commit/81efcf369d8aebf41f4cdc75a9905b4c5f54eb0d))
* **core:** reuse committed sticky rows and streamline native drawing ([94e5733](https://github.com/nhcorrea/react-native-nitro-list/commit/94e573366a112d15ed04339993be9f4a4022eacf))
* **core:** shift fling buffer directionally and detect idle shrink refill ([729845c](https://github.com/nhcorrea/react-native-nitro-list/commit/729845c3ddc4e8060dc2e6bdf4cce7ad51a4e2a0))
* **list:** defer mid-scroll slot offset sync and headroom-gate resize ([2b8f829](https://github.com/nhcorrea/react-native-nitro-list/commit/2b8f829d1010630bf503ea225d5b5bac6dbd6765))
* **list:** expand overscan synchronously and preserve pending native syncs ([1dc22e9](https://github.com/nhcorrea/react-native-nitro-list/commit/1dc22e906935c5a8a016d2abf24c0a9f54c48caf))
* **list:** skip edge checks while scrolling far from both edges ([39417b2](https://github.com/nhcorrea/react-native-nitro-list/commit/39417b265b25d262b6b33e70493384c96be34d45))
* **list:** skip redundant Android syncNow on carried in-place updates ([a5d2de9](https://github.com/nhcorrea/react-native-nitro-list/commit/a5d2de9b385a179759b5a71b560ef98e5d7a9e6c))
* **native:** add Android RenderNode canvas cell and iOS CoreText/image caches ([2d96f51](https://github.com/nhcorrea/react-native-nitro-list/commit/2d96f5104a31e24d328e288ddbbbd664f0781026))
* **template:** add iOS single-View NLTemplateCanvasCell and opaque prioritized image pipeline ([c034d6a](https://github.com/nhcorrea/react-native-nitro-list/commit/c034d6a2c684c6d8d4fdbf3e507d6e45c6328b60))
* **template:** use 256-item windowed packing and single-pass UTF-8 encoder ([920edf5](https://github.com/nhcorrea/react-native-nitro-list/commit/920edf500c3a8fd7a3813e2636d359ea13010f91))

### 🔄 Code Refactors

* **template:** rename Nitro.* primitives to NitroList.* and attach directly on NitroList ([4e08eea](https://github.com/nhcorrea/react-native-nitro-list/commit/4e08eeac6ea2759d1040779db5093cd8d71e5bd8))

### 📚 Documentation

* **template:** document the NitroList 3 migration and docs domain ([27416bc](https://github.com/nhcorrea/react-native-nitro-list/commit/27416bcc2b83cfda50f86bb479c92ad7451ceae2))

## [2.6.3](https://github.com/[secure]/react-native-nitro-list/compare/v2.6.2...v2.6.3) (2026-11-26)

### 🐛 Bug Fixes

* **list:** fix native-host reveal, fabric offsets, and in-place flash ([1ee0c4a](https://github.com/[secure]/react-native-nitro-list/commit/1ee0c4a5027abeb07edb484f39c2ab7b00fb206e))

## [2.6.2](https://github.com/[secure]/react-native-nitro-list/compare/v2.6.1...v2.6.2) (2026-11-22)

### 🐛 Bug Fixes

* **example:** adopt UIScene lifecycle for iOS simulator launch ([87fc429](https://github.com/[secure]/react-native-nitro-list/commit/87fc4291e1d6fecac2bdc3d25ca70de5e4f2fd21))
* **ios:** prevent blank screens in native host and fabric view recycling ([93f7cdb](https://github.com/[secure]/react-native-nitro-list/commit/93f7cdb763647e50becce6f544ca72dc534648c5))

## [2.6.1](https://github.com/[secure]/react-native-nitro-list/compare/v2.6.0...v2.6.1) (2026-11-22)

### 🐛 Bug Fixes

* **ios:** include ios .hpp headers in npm package and podspec ([583a5c2](https://github.com/[secure]/react-native-nitro-list/commit/583a5c21b10b891637ec933119992677b56cd382))

## [2.6.0](https://github.com/[secure]/react-native-nitro-list/compare/v2.5.1...v2.6.0) (2026-11-22)

### ✨ Features

* **list:** add prepareItem to warm up items instead of mounting them early ([b44048f](https://github.com/[secure]/react-native-nitro-list/commit/b44048ff1d162eb538994f09b57730e27c38fecc))
* **native-host:** add C++ slot pool, UI-thread native host, and image prefetching ([0dfe1dc](https://github.com/[secure]/react-native-nitro-list/commit/0dfe1dccafa1282cb1a045d8a118baab41399e72))
* **native-template:** add opt-in zero-js declarative native cell templates ([ca2700a](https://github.com/[secure]/react-native-nitro-list/commit/ca2700a69df04c8d9102f759c4711557863f2843))

### 💨 Performance Improvements

* **core:** optimize layout core block stats, defaults, and optional peer deps ([a6049bd](https://github.com/[secure]/react-native-nitro-list/commit/a6049bd18f3e1b7bede924b0e295b7ceb890bcb7))

## [2.5.1](https://github.com/[secure]/react-native-nitro-list/compare/v2.5.0...v2.5.1) (2026-11-03)

### 🐛 Bug Fixes

* **android:** call getFlingAnimator explicitly so kotlin 2.2 compiles ([a06b54b](https://github.com/[secure]/react-native-nitro-list/commit/a06b54b7fcbe30d50d10707630dbe8073f3a611f))

## [2.5.0](https://github.com/[secure]/react-native-nitro-list/compare/v2.4.0...v2.5.0) (2026-11-02)

### ✨ Features

* **list:** add opt-in eager mount flag ([e1016a8](https://github.com/[secure]/react-native-nitro-list/commit/e1016a8850d8649d821b0e08e3395bfb658d6ac6))
* **list:** skip drawing off-screen items on Android by clipping them ([86682e1](https://github.com/[secure]/react-native-nitro-list/commit/86682e10f1700d06a28fad8c862515727221ca71))
* **list:** warn in dev when cells keep mounting without recycleItems ([1c79251](https://github.com/[secure]/react-native-nitro-list/commit/1c79251c4e82fb93f29ac616f1716746fc48fe4c))

### 🐛 Bug Fixes

* **android:** keep the end clamp from doubling a correction above the anchor ([d9cf098](https://github.com/[secure]/react-native-nitro-list/commit/d9cf098a6dd002cb9a980aed0d278da8ddd9ae33))
* **android:** release unmounted scroll views held for a pending scroll ([991d48a](https://github.com/[secure]/react-native-nitro-list/commit/991d48a06780b226b61e80975538624693478d7f))
* **core:** count frozen size observations in the reported memory ([815a1f9](https://github.com/[secure]/react-native-nitro-list/commit/815a1f922c577541bbbf2944769f0b31502ae93d))
* **core:** reject non-finite and oversized item sizes and type means ([dc8f7b7](https://github.com/[secure]/react-native-nitro-list/commit/dc8f7b712c82a6f81113f3ec2c3526ab672006fd))
* **core:** release frozen observations when resetting layout ([d9e1842](https://github.com/[secure]/react-native-nitro-list/commit/d9e1842a4bdd17d1b7e34a7d3611d3dd551854c0))
* **core:** validate scroll, viewport and config inputs at the engine boundary ([7637e6c](https://github.com/[secure]/react-native-nitro-list/commit/7637e6c3468f135292c34c3aed8cd87b9ca2422d))
* **list:** bound the recycling pool to retained slots ([bfcc183](https://github.com/[secure]/react-native-nitro-list/commit/bfcc18301d57d5a3a9cd20e6ccfb0941737b7385))
* **list:** keep a deep animated jump on target when its momentum outlasts the command ([f597bb2](https://github.com/[secure]/react-native-nitro-list/commit/f597bb2e4895c6415d0a8193ef23dadee4b66b7c))
* **list:** keep a list that lands within a pixel of the start at the start ([f2a0a1c](https://github.com/[secure]/react-native-nitro-list/commit/f2a0a1c5a9c03e4a142fab7ffa1bd32d571d156d))
* **list:** keep position corrections exact near the scroll offset ([3122f01](https://github.com/[secure]/react-native-nitro-list/commit/3122f01e1b517fa25f036e90f7a16bb1dedea712))
* **list:** keep position corrections in step with drags and flings ([160225c](https://github.com/[secure]/react-native-nitro-list/commit/160225c7d79b285a4f104e629b53865d0c60eb31))
* **list:** keep stale scroll events from undoing position corrections ([c38e61e](https://github.com/[secure]/react-native-nitro-list/commit/c38e61ed5ef4ccfd3c7f1ea8fe598408da73f5e6))
* **list:** keep the cell with the focused input rendered off-window ([d7850e8](https://github.com/[secure]/react-native-nitro-list/commit/d7850e82d8957efc3070482a2b1be0ef08879437))
* **list:** keep the idle reserve from clearing the scroll-to-index target ([ca17ca8](https://github.com/[secure]/react-native-nitro-list/commit/ca17ca8ec4281f9fa50ab9501bcab303cd319e8d))
* **list:** land deep animated index jumps on the exact pixel ([adba16a](https://github.com/[secure]/react-native-nitro-list/commit/adba16acf9d81bd93da35914d97e8b0fae7182a9))
* **list:** position deep cells from a float-exact origin ([5a7b9d6](https://github.com/[secure]/react-native-nitro-list/commit/5a7b9d6417e88e0740ab64a5c8350dc5266bc1a0))
* **list:** preserve focused hosts across data permutations ([63c260f](https://github.com/[secure]/react-native-nitro-list/commit/63c260f661873da82620265a253a46de3edd5dea))
* **list:** refresh cell content when data version changes ([de46ba3](https://github.com/[secure]/react-native-nitro-list/commit/de46ba3d7762ca866c7b632c58c18d52a29b7e2b))
* **list:** restore fixed cell measurement wrapper ([f551207](https://github.com/[secure]/react-native-nitro-list/commit/f5512072c07b9dabe88d391392f3dd239f1e1439))
* **list:** restore idle reserve scheduling ([d7dad38](https://github.com/[secure]/react-native-nitro-list/commit/d7dad3888b602e2f9abe961a0ecf226295e226b5))
* **list:** retain focused keys across data remapping ([fa88ca9](https://github.com/[secure]/react-native-nitro-list/commit/fa88ca9c461f4e02c8b831ef8fc401709e43f2f2))
* **list:** stop eager mount cleanups from retaining the first data ([bec4ccf](https://github.com/[secure]/react-native-nitro-list/commit/bec4ccf2c64c0cbae7cfcfdc41bcfc0e938aaeb5))
* **list:** stop native sticky headers from retaining the first data on android ([33d7682](https://github.com/[secure]/react-native-nitro-list/commit/33d76826d969cd7a414ce22e352a751c5090bd3f))
* **list:** stop retaining the first data generation after mount ([8d4ddfa](https://github.com/[secure]/react-native-nitro-list/commit/8d4ddfaddad4481300fdf91685c5e8b611616a27))

### 💨 Performance Improvements

* **android:** pace the fling prewarm by confirmed native mounts ([86e3ed6](https://github.com/[secure]/react-native-nitro-list/commit/86e3ed6e800c773684b505efe912dd6ce96a638c))
* **core:** bias the render window toward the scroll direction ([0118c4c](https://github.com/[secure]/react-native-nitro-list/commit/0118c4ce1a3dcce15a006d48dece9c25d5394e21))
* **core:** update single-column offsets per block ([2066fbe](https://github.com/[secure]/react-native-nitro-list/commit/2066fbe3c9e85bf71848e540ac752e9b10e0f3e7))
* **list:** approach far animated index jumps from two viewports away ([00eda63](https://github.com/[secure]/react-native-nitro-list/commit/00eda63f32b9162529e412bf74f771854909606f))
* **list:** defer idle reserve during scroll ([ec207b4](https://github.com/[secure]/react-native-nitro-list/commit/ec207b48acb83fb7a055e9b10c8df2cc95a257a3))
* **list:** drive Android sticky headers with a native interpolation ([4466939](https://github.com/[secure]/react-native-nitro-list/commit/4466939e1c58a1ff680982b823b08b60028c789e))
* **list:** keep admitted prewarm cells when a touch catches a fling ([3398572](https://github.com/[secure]/react-native-nitro-list/commit/33985724a56f84929c91b94f8f05edb8d01717c7))
* **list:** park cells near the window off screen instead of hiding them ([c17c15d](https://github.com/[secure]/react-native-nitro-list/commit/c17c15d68a98904f444a57f84804f72622eac850))
* **list:** prepare a cell reserve while idle and cap fling prewarm ([c350951](https://github.com/[secure]/react-native-nitro-list/commit/c3509518f5a0712cacba00d4453e98af4cf4db13))
* **list:** render further ahead after the JS thread stalls during motion ([5075ec4](https://github.com/[secure]/react-native-nitro-list/commit/5075ec429ec70a32f2ea4251107fa58b58974cba))
* **list:** reuse a free cell of another type before creating one ([fa52958](https://github.com/[secure]/react-native-nitro-list/commit/fa529585ce28889b7b2f524e4e098deffd6cc728))
* **list:** skip measurement wrapper for fixed cells ([4d07d9c](https://github.com/[secure]/react-native-nitro-list/commit/4d07d9c075740c640c2b30baf4d1f8b730361717))

### 🔄 Code Refactors

* **list:** keep the experimental prepareItem prop out of the public types ([73916bf](https://github.com/[secure]/react-native-nitro-list/commit/73916bfad67b1198c2740fc3c1422c14795b59b4))

## [2.4.0](https://github.com/[secure]/react-native-nitro-list/compare/v2.3.0...v2.4.0) (2026-10-04)

## [2.3.0](https://github.com/[secure]/react-native-nitro-list/compare/v2.2.1...v2.3.0) (2026-09-02)

## [2.2.1](https://github.com/[secure]/react-native-nitro-list/compare/v2.2.0...v2.2.1) (2026-08-28)
