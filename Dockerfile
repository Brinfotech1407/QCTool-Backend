FROM node:22-bookworm
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
RUN DATABASE_URL="postgresql://x:x@localhost:5432/x" npx prisma generate
RUN npm run build
ENV NODE_ENV=production
EXPOSE 3000
# src/ stays in the image: PDF and Excel certificates read src/assets/logo.png
CMD ["node", "dist/main"]
