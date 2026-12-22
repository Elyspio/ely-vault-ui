# Builds the Linux packages (AppImage, deb) from Windows: app/scripts/release/release.ts builds it from the repository root, mounts app/dist and runs it
FROM node:26-bookworm

ARG PNPM_VERSION=12.30.1
WORKDIR /project

# electronuserland/builder stops at Node 24: install the few system tools electron-builder needs for the deb target
RUN apt-get update \
	&& apt-get install -y --no-install-recommends fakeroot \
	&& rm -rf /var/lib/apt/lists/*

# Node 25+ images ship without corepack
RUN npm install -g pnpm@${PNPM_VERSION}

COPY app/package.json app/pnpm-lock.yaml app/pnpm-workspace.yaml ./

RUN pnpm install --frozen-lockfile

COPY app/ .

# RELEASE_VERSION (development builds) sets the version of the packages without changing package.json
CMD ["sh", "-c", "pnpm build && pnpm exec electron-builder --config config/electron-builder.yml --linux AppImage deb --publish never ${RELEASE_VERSION:+-c.extraMetadata.version=$RELEASE_VERSION}"]
