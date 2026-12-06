FROM node:24-alpine

WORKDIR /workspace
COPY . .
RUN npm install

ARG SERVICE
ENV SERVICE=${SERVICE}
EXPOSE 3000
CMD ["sh", "-c", "npx tsx services/${SERVICE}/src/index.ts"]