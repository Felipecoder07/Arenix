const fs = require('node:fs');
const path = require('node:path');

const athleteIndex = path.resolve(__dirname, '../../../tela cliente/dist/index.html');
const panelIndex = path.resolve(__dirname, '../../../frontend/dist/index.html');

module.exports = function spaFallback(req, res, next) {
  if ((req.method === 'GET' || req.method === 'HEAD') && !req.path.startsWith('/api') && !req.path.startsWith('/uploads')) {
    if (/^\/(?:athlete\/)?arena\/[A-Za-z0-9-]+\/?$/.test(req.path) || /^\/athlete\/?$/.test(req.path)) {
      if (fs.existsSync(athleteIndex)) return res.sendFile(athleteIndex);
      return res.sendStatus(503);
    }
    if (req.path.startsWith('/athlete/') || req.path.startsWith('/assets/')) return res.sendStatus(404);
    if (fs.existsSync(panelIndex)) return res.sendFile(panelIndex);
  }
  next();
};
