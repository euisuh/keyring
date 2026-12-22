from getpass import getpass
from hashlib import scrypt
from secrets import token_bytes

identifier = input("Legacy API identifier: ")
salt = token_bytes(16)
digest = scrypt(getpass("Legacy API password: ").encode(), salt=salt,
                n=32768, r=8, p=3, dklen=32, maxmem=64 * 1024 * 1024)
print(f"{identifier}:{salt.hex()}:{digest.hex()}")
