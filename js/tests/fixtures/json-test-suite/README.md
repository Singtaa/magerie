# JSONTestSuite parsing cases

The `test_parsing` cases of [nst/JSONTestSuite](https://github.com/nst/JSONTestSuite)
at 1ef36fa0 (2024-11-22), MIT licensed (`LICENSE`), copied byte for byte.
`.gitattributes` marks the folder `-text` so no checkout converts them.

`y_` must parse, `n_` must be rejected, `i_` is implementation-defined. Used by
`js/tests/core-json.test.tsx` to pin the core JSON reader (`src/core/json`); the
`i_` rules are written in `src/core/json/Json.h`.
