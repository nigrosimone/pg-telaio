# Changelog

## [1.2.0](https://github.com/nigrosimone/pg-telaio/compare/v1.1.0...v1.2.0) (2026-12-26)

### Features

* abortSignal() gives a query up when its signal aborts, and stops it on Postgres when it runs alone ([b8a180a](https://github.com/nigrosimone/pg-telaio/commit/b8a180aae2c49b0cb38a2f6a44222b124c1bda02))

## [1.1.0](https://github.com/nigrosimone/pg-telaio/compare/v1.0.0...v1.1.0) (2026-12-06)

### Features

* add append() and setName() to ease the move from sql-template-strings ([8f214c7](https://github.com/nigrosimone/pg-telaio/commit/8f214c7c05382f657f894a9841757689becd3eb9))

## [1.0.0](https://github.com/nigrosimone/pg-telaio/compare/v0.1.2...v1.0.0) (2026-08-22)

### Bug Fixes

* dependabot ignore takes no dependency-type ([e4b7687](https://github.com/nigrosimone/pg-telaio/commit/e4b7687a145afda952e71040c7ccadbc7f4d9c1a))
* keep the source type-checkable on both tsc 6 and tsc 7 ([5d1ff98](https://github.com/nigrosimone/pg-telaio/commit/5d1ff9867d687e7b325e89d8341e45e2428727e7))
* read the declarations without the compiler api, which tsc 7 no longer ships ([34d70c6](https://github.com/nigrosimone/pg-telaio/commit/34d70c65eee357655336c0d09b66efe8c3c0bafc))

## [0.1.2](https://github.com/nigrosimone/pg-telaio/compare/v0.1.1...v0.1.2) (2026-08-21)

### Bug Fixes

* the stall guard keeps its opinion at the cap and confirms it after a pause ([382aea5](https://github.com/nigrosimone/pg-telaio/commit/382aea5409ef5c265e76b462eb2650fc954181fe))

## [0.1.1](https://github.com/nigrosimone/pg-telaio/compare/v0.1.0...v0.1.1) (2026-08-21)

### Bug Fixes

* the pipelined connections open on demand instead of all at createSql ([ed4517a](https://github.com/nigrosimone/pg-telaio/commit/ed4517aded315fa52e3dd351bce2abd5db9d056b))

## 0.1.0 (2026-08-21)

### Features

* pg-telaio, a sql tagged template for node-postgres ([0ab8d79](https://github.com/nigrosimone/pg-telaio/commit/0ab8d79c7750c6dc999e8da9171588a38f928bf2))

Nothing is released yet. Release tooling will prepend the sections here.
