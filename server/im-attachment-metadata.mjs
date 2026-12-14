export function validateAttachment(value) {
  if (value === null) return null;
  const {id,name,mime,kind,size,sha256} = value;
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(id) ||
      typeof name !== 'string' || !name.trim() || name.length > 255 ||
      name === '.' || name === '..' || /[\/\\\x00-\x1f\x7f]/.test(name) ||
      typeof mime !== 'string' || !/^[a-z0-9][a-z0-9._+-]{0,63}\/[a-z0-9][a-z0-9._+-]{0,63}$/.test(mime) ||
      !['image','file','voice'].includes(kind) || (kind === 'image' && !mime.startsWith('image/')) ||
      (kind === 'voice' && !mime.startsWith('audio/')) ||
      !Number.isSafeInteger(size) || size < 1 ||
      typeof sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(sha256)) {
    throw Object.assign(new Error('Invalid attachment metadata'), {status:400});
  }
  return {id,name,mime,kind,size,sha256};
}
