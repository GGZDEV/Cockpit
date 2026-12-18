'use strict';
// Chiffrement au repos des secrets agents (AES-256-GCM). La clé reste à côté des données,
// hors du dépôt et des fichiers publics : sauvegarder le dossier complet, clé comprise.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');

function secretStorage(directory) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = path.join(directory, 'storage.key');
  try { fs.writeFileSync(file, crypto.randomBytes(32), { flag: 'wx', mode: 0o600 }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  const key = fs.readFileSync(file); if (key.length !== 32) throw Error('Clé de stockage invalide.');
  return {
    encrypt(value) { const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', key, iv); return Buffer.concat([iv, cipher.update(String(value), 'utf8'), cipher.final(), cipher.getAuthTag()]).toString('base64'); },
    decrypt(value) { const data = Buffer.from(value, 'base64'); if (data.length < 28) throw Error('Secret invalide.'); const decipher = crypto.createDecipheriv('aes-256-gcm', key, data.subarray(0, 12)); decipher.setAuthTag(data.subarray(-16)); return Buffer.concat([decipher.update(data.subarray(12, -16)), decipher.final()]).toString('utf8'); },
  };
}
module.exports = { secretStorage };
