FROM node:24-alpine

WORKDIR /workspace
COPY . .
RUN npm ci --prefer-online --no-audit --fund=false

ARG SERVICE
ENV SERVICE=${SERVICE}
EXPOSE 3000
CMD ["sh", "-c", "node --experimental-strip-types services/${SERVICE}/src/index.ts"]