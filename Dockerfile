FROM node:22-alpine
WORKDIR /app
COPY package.json index.html ./
COPY server ./server
ENV PORT=3000 DATA_DIR=/data
VOLUME /data
EXPOSE 3000
CMD ["node", "server/server.js"]
