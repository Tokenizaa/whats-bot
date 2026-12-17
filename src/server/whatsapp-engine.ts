
    try {
      // Convert IWebMessageInfo to WAMessage for downloadMediaMessage
      const waMsg: import('@whiskeysockets/baileys').WAMessage = {
        key: msg.key as import('@whiskeysockets/baileys').WAMessageKey,
        message: msg.message,
        messageTimestamp: msg.messageTimestamp ? Number(msg.messageTimestamp) : Math.floor(Date.now() / 1000),
        status: msg.status,
        ...msg
      } as import('@whiskeysockets/baileys').WAMessage;

      const mediaMessage = m.imageMessage || m.videoMessage || m.audioMessage || m.documentMessage || m.stickerMessage;
      const maxMediaBytes = 25 * 1024 * 1024;
      const reportedLength = mediaMessage?.fileLength ? Number(mediaMessage.fileLength) : 0;
      if (reportedLength > maxMediaBytes) throw new Error('Mídia recebida excede o limite de 25 MB');

      const buffer = await downloadMediaMessage(waMsg, 'buffer', {}, { reuploadRequest: async () => waMsg, logger: { level: 'silent', child: () => ({}) } as any });
      if (buffer.length > maxMediaBytes) throw new Error('Mídia recebida excede o limite de 25 MB');
      const base64 = buffer.toString('base64');
      const mimeType = (mediaMessage as any)?.mimetype ||
        (mediaType === 'image' ? 'image/jpeg' : mediaType === 'video' ? 'video/mp4' : mediaType === 'audio' ? 'audio/ogg' : 'application/octet-stream');

      return {
        url: `data:${mimeType};base64,${base64}`,
        fileName: m.documentMessage?.fileName || (m.imageMessage ? 'image.jpg' : m.videoMessage ? 'video.mp4' : m.audioMessage ? 'audio.ogg' : 'file'),
        fileSize: buffer.length.toString()
      };
    } catch (err) {
      console.warn('[Baileys] Falha ao baixar mídia:', err);
      return null;
    }