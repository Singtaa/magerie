declare module "./magerie" {
  interface MagerieGlobal {
  crypto: {
    /** Lowercase hex. */
    sha256(buffer: ArrayBuffer | Uint8Array): string;
    /** OS CSPRNG, lowercase hex. `nBytes` (default 16) is clamped to 1..64. */
    randomHex(nBytes?: number): string;
    /** Skips whitespace, stops at the first `=`, null on any other invalid
     *  character (strip a data-URL prefix first). Use it for anything beyond
     *  trivial sizes: a QuickJS decoder takes ~14 s/MB. */
    base64Decode(s: string): ArrayBuffer | null;
    /** With padding. */
    base64Encode(buffer: ArrayBuffer | Uint8Array): string;
    /** Detached signature (64 bytes), key 32 bytes (TweetNaCl). The addon
     *  registry's trust gate: the math stays native. */
    verifyEd25519(
      message: string | ArrayBuffer | Uint8Array,
      signatureBase64: string,
      publicKeyBase64: string,
    ): boolean;
  };
  }
}

export {};
