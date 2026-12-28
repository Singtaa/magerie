// Tokenizer module — pluggable text tokenization

export type {
    Tokenizer,
    TokenizerState,
    TokenizedLine,
    StyledToken,
    LineDecoration,
    LanguageDefinition,
} from "./types"

export { createCodeTokenizer, getTokenColor } from "./createCodeTokenizer"
export { createMarkdownTokenizer } from "./createMarkdownTokenizer"
export { getLanguage } from "./languages"
