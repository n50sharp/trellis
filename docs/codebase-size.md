# Kheira codebase size per version

Cheng 11 Dec 2026: "I think it important to house keep the codebase. Take the size of the codebase for every future version." Measured by scripts/codebase_size.py at each release commit (git-tracked files; lock files, images, node_modules, vendor and testdata left out). Tests = *_test.go, *.test.ts/mjs, tests/ folders.

| Version | Date | Commit | Files | Product code lines | Test lines | UI lines (html/css) | Docs lines | Other lines | Plan lines | Total lines | Repo MB | Release MB |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 1.0.0 | 2026-12-02 | 3721361d | 2,564 | 194,470 | 175,423 | 19,777 | 22,318 | 27,525 | - | 439,513 | 18.3 | - |
| 1.0.20 | 2026-12-08 | b8c88d69 | 3,307 | 226,568 | 232,113 | 17,742 | 28,836 | 41,485 | - | 546,744 | 25.0 | - |
| 1.1.0 | 2026-12-10 | 9f7c4e52 | 3,528 | 242,780 | 246,883 | 18,038 | 30,701 | 43,171 | - | 581,573 | 27.0 | 1061.4 |
| 1.1.1 | 2026-12-11 | 57160b06 | 3,631 | 249,881 | 255,817 | 18,108 | 31,546 | 43,343 | - | 598,695 | 27.9 | 1063.4 |
| 1.1.2 | 2026-12-12 | c8cacfc3 | 3,781 | 261,995 | 276,701 | 19,822 | 32,939 | 43,401 | - | 634,858 | 29.8 | 1066.1 |
| 1.5.0 | 2026-12-25 | 60b7347f | 5,081 | 288,723 | 326,299 | 22,184 | 63,256 | 83,872 | 19,019 | 803,353 | 45.6 | 736.8 |
