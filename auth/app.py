from hashlib import scrypt
import hmac
import os
from flask import Flask, request, jsonify

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 16 * 1024


@app.route('/keyring/api/auth', methods=['POST'])
def auth():
    try:
        stored_id, salt_hex, digest_hex = os.environ.get('KEYRING_CREDENTIAL_HASH', '').rsplit(':', 2)
        salt, digest = bytes.fromhex(salt_hex), bytes.fromhex(digest_hex)
        if not stored_id or len(salt) != 16 or len(digest) != 32:
            raise ValueError
    except ValueError:
        return jsonify({'error': 'Server misconfigured'}), 500

    data = request.get_json(silent=True)
    if not isinstance(data, dict) or not all(isinstance(data.get(key), str) for key in ('id', 'password')):
        return jsonify({'error': 'Invalid request'}), 400
    # compare_digest only accepts ASCII strings. Compare UTF-8 bytes.
    try:
        supplied_id = data['id'].encode()
        supplied_pw = data['password'].encode()
    except UnicodeEncodeError:
        return jsonify({'error': 'Invalid request'}), 400
    id_match = hmac.compare_digest(supplied_id, stored_id.encode())
    pw_match = hmac.compare_digest(
        scrypt(supplied_pw, salt=salt, n=32768, r=8, p=3, dklen=32, maxmem=64 * 1024 * 1024),
        digest,
    )
    if id_match and pw_match:
        return jsonify({'ok': True}), 200
    return jsonify({'error': 'Invalid credentials'}), 401


@app.route('/keyring/api/health')
def health():
    return jsonify({'status': 'ok'}), 200


if __name__ == '__main__':
    app.run(host='0.0.0.0', port=8080)
