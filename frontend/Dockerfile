# The build stage runs on the builder's native platform (the output is static files), so
# multi-architecture images do not emulate the Node build.
FROM --platform=$BUILDPLATFORM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

FROM nginx:1.27-alpine
RUN apk add --no-cache openssl
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY docker/40-flowforge-auth.sh /docker-entrypoint.d/40-flowforge-auth.sh
RUN sed -i 's/\r$//' /docker-entrypoint.d/40-flowforge-auth.sh && chmod +x /docker-entrypoint.d/40-flowforge-auth.sh \
    && echo 'auth_basic off;' > /etc/nginx/flowforge-auth.inc
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1/healthz >/dev/null || exit 1
