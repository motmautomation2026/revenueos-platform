"""
App-level encryption of the project credentials' secrets (revenueos_project_credentials.secret), the same as the
platform's lib/credentials-crypto.ts: AES-256-GCM, v1.<iv>.<tag>.<ciphertext> (base64url, no padding), key
CREDENTIALS_KEY (32 bytes, base64). A shared test vector keeps the two in step.

    python credentials_crypto.py selftest
"""

import base64
import binascii
import os
import sys


def credentials_key(value: str | None = None) -> bytes | None:
    """The key from CREDENTIALS_KEY, or None when it is missing or not 32 bytes (then the old fields are used)."""
    raw = (os.getenv("CREDENTIALS_KEY") if value is None else value) or ""
    try:
        key = base64.b64decode(raw.strip(), validate=True)
    except (binascii.Error, ValueError):
        return None
    return key if len(key) == 32 else None


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _unb64(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def encrypt_secret(text: str, key: bytes, iv: bytes | None = None) -> str:
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    iv = iv or os.urandom(12)
    sealed = AESGCM(key).encrypt(iv, text.encode("utf-8"), None)
    return ".".join(["v1", _b64(iv), _b64(sealed[-16:]), _b64(sealed[:-16])])


def decrypt_secret(token: str, key: bytes) -> str:
    """The text, or raises ValueError when the value is not ours, was changed, or the key is wrong."""
    from cryptography.exceptions import InvalidTag
    from cryptography.hazmat.primitives.ciphers.aead import AESGCM
    parts = (token or "").split(".")
    if len(parts) != 4 or parts[0] != "v1":
        raise ValueError("Not an encrypted credential.")
    _, iv, tag, ct = parts
    try:
        return AESGCM(key).decrypt(_unb64(iv), _unb64(ct) + _unb64(tag), None).decode("utf-8")
    except (InvalidTag, binascii.Error) as error:
        raise ValueError("The credential could not be decrypted.") from error


# The shared test vector (tests/credentials-crypto.test.ts has the same three lines).
VECTOR_KEY = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8="
VECTOR_TEXT = '{"password":"s3cret"}'
VECTOR_TOKEN = "v1.oKGio6Slpqeoqaqr.7DOmnKeYJGJJpvLdWw06RA.nToMTDa4ddAQAaXpJQnzvQLJLTLv"


def selftest() -> None:
    failures = []

    def expect(label: str, condition: bool) -> None:
        print(("ok   " if condition else "FAIL ") + label)
        if not condition:
            failures.append(label)

    def refused(token: str, key: bytes) -> bool:
        try:
            decrypt_secret(token, key)
        except ValueError:
            return True
        return False

    key = credentials_key(VECTOR_KEY)
    expect("the shared vector encrypts to the same text as the platform",
           encrypt_secret(VECTOR_TEXT, key, bytes(range(0xA0, 0xAC))) == VECTOR_TOKEN)
    expect("and decrypts back", decrypt_secret(VECTOR_TOKEN, key) == VECTOR_TEXT)
    expect("a random IV round-trips", decrypt_secret(encrypt_secret("pässwörd", key), key) == "pässwörd")
    expect("a wrong key is refused", refused(VECTOR_TOKEN, bytes(32)))
    tampered = VECTOR_TOKEN[:-1] + ("w" if VECTOR_TOKEN[-1] != "w" else "x")
    expect("a changed ciphertext is refused", refused(tampered, key))
    expect("plain text is refused", refused("s3cret", key))
    expect("no key, a short key or junk = not configured",
           credentials_key("") is None and credentials_key(base64.b64encode(bytes(16)).decode()) is None
           and credentials_key("not base64!") is None)
    if failures:
        sys.exit(f"{len(failures)} check(s) failed")
    print("all credentials_crypto checks passed")


if __name__ == "__main__":
    if sys.argv[1:] == ["selftest"]:
        selftest()
    else:
        print(__doc__)
