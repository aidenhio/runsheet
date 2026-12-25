"""Encryption at rest, password hashing and session tokens."""

import hashlib
import hmac
import json
import os
import secrets
import time
from functools import lru_cache

from cryptography.fernet import Fernet
from cryptography.hazmat.primitives import serialization

from . import config


@lru_cache
def _key() -> bytes:
    path = config.DATA_DIR / "secret.key"
    if not path.exists():
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "wb") as f:
            f.write(Fernet.generate_key())
    return path.read_bytes().strip()


def encrypt(value) -> str:
    return Fernet(_key()).encrypt(json.dumps(value).encode()).decode()


def decrypt(token: str | None):
    return json.loads(Fernet(_key()).decrypt(token.encode())) if token else {}


def hash_password(password: str) -> str:
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(password.encode(), salt=salt, n=2**14, r=8, p=1)
    return f"{salt.hex()}${digest.hex()}"


def verify_password(password: str, stored: str) -> bool:
    salt, digest = stored.split("$")
    actual = hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt), n=2**14, r=8, p=1)
    return hmac.compare_digest(actual.hex(), digest)


def _sign(payload: str, password_hash: str) -> str:
    # Mixing in the password hash means changing the password ends every session.
    return hmac.new(_key() + password_hash.encode(), payload.encode(), hashlib.sha256).hexdigest()


def make_session(username: str, password_hash: str) -> str:
    payload = f"{username}|{int(time.time()) + config.SESSION_DAYS * 86400}"
    return f"{payload}|{_sign(payload, password_hash)}"


def check_session(token: str, username: str, password_hash: str) -> bool:
    payload, _, signature = token.rpartition("|")
    if not hmac.compare_digest(signature, _sign(payload, password_hash)):
        return False
    name, _, expires = payload.rpartition("|")
    return name == username and int(expires) > time.time()


def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def plain_private_key(key: str, passphrase: str | None) -> str:
    """Return the key in unencrypted OpenSSH form. Raises ValueError if it can't be read."""
    data = key.replace("\r\n", "\n").strip().encode() + b"\n"
    password = passphrase.encode() if passphrase else None
    load = (
        serialization.load_ssh_private_key if b"BEGIN OPENSSH" in data else serialization.load_pem_private_key
    )
    try:
        parsed = load(data, password=password)
    except TypeError as e:
        if password is None:
            raise ValueError("This private key needs its passphrase") from e
        parsed = load(data, password=None)  # a passphrase was given for a key that has none
    except Exception as e:
        raise ValueError("The private key could not be read. Check the key and its passphrase") from e
    return parsed.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.OpenSSH, serialization.NoEncryption()
    ).decode()
