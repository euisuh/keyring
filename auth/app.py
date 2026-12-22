import hmac
import os
from flask import Flask, request, jsonify

app = Flask(__name__)


@app.route('/keyring/api/auth', methods=['POST'])
def auth():
    credential = os.environ.get('KEYRING_CREDENTIAL', '')
    parts = credential.split(':', 1)
    if len(parts) != 2 or not parts[0] or not parts[1]:
        return jsonify({'error': 'Server misconfigured'}), 500

    stored_id, stored_pw = parts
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
    pw_match = hmac.compare_digest(supplied_pw, stored_pw.encode())
    if id_match and pw_match:
        return jsonify({'ok': True}), 200
    return jsonify({'error': 'Invalid credentials'}), 401


@app.route('/keyring/api/health')
def health():
    return jsonify({'status': 'ok'}), 200


if __name__ == '__main__':
    app.run(host='0.0.0.0', port=8080)
