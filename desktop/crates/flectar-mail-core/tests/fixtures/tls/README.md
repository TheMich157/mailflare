The TLS tests generate their certificates and private keys with `rcgen` when
they run (`src/generated_tls.rs`). Nothing in this directory is a credential.
Do not commit a private key here.
