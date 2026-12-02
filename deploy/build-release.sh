#!/usr/bin/env bash
# Build the server release files into a folder (the GitHub release workflow uses this):
#   VERSION, SHA256SUMS and
#   warehouse: install.sh, ims-server.tar.gz, ims-image-<arch>.tar.gz
#   e-shop:    install-shop.sh, shop-server.tar.gz, shop-image-<arch>.tar.gz
#
#   deploy/build-release.sh <out-dir> [platforms]      (default platforms: linux/amd64,linux/arm64)
#
# Needs Docker with buildx. RELEASE_PARTS="ims shop" (default) or one of them.
# IMS_DOCKERFILE/IMS_BUILD_ARGS and SHOP_DOCKERFILE/SHOP_BUILD_ARGS change the builds (local tests).
set -Eeuo pipefail
cd "$(dirname "$0")/.."
OUT="${1:?usage: deploy/build-release.sh <out-dir> [platforms]}"
PLATFORMS="${2:-linux/amd64,linux/arm64}"
PARTS=" ${RELEASE_PARTS:-ims shop} "
VERSION="${IMS_RELEASE_VERSION:-$(node -p "require('./package.json').version")}"
mkdir -p "$OUT"
echo "$VERSION" >"$OUT/VERSION"
if [[ "$PARTS" == *" ims "* ]]; then
  cp deploy/install.sh "$OUT/install.sh"
  tar -czf "$OUT/ims-server.tar.gz" -C deploy/server --owner=0 --group=0 docker-compose.yml caddy ims systemd
fi
if [[ "$PARTS" == *" shop "* ]]; then
  cp deploy/install-shop.sh "$OUT/install-shop.sh"
  tar -czf "$OUT/shop-server.tar.gz" -C deploy/shop --owner=0 --group=0 docker-compose.yml caddy eshop systemd
fi

IFS=',' read -ra platforms <<<"$PLATFORMS"
for platform in "${platforms[@]}"; do
  arch="${platform#linux/}"
  if [[ "$PARTS" == *" ims "* ]]; then
    echo "== Warehouse image $VERSION for $platform"
    # shellcheck disable=SC2086
    docker buildx build --platform "$platform" -f "${IMS_DOCKERFILE:-Dockerfile}" ${IMS_BUILD_ARGS:-} \
      --provenance=false --sbom=false -t "warehouse-ims:$VERSION" --load .
    docker save "warehouse-ims:$VERSION" | gzip -6 >"$OUT/ims-image-$arch.tar.gz"
  fi
  if [[ "$PARTS" == *" shop "* ]]; then
    echo "== E-shop image $VERSION for $platform"
    # shellcheck disable=SC2086
    docker buildx build --platform "$platform" -f "${SHOP_DOCKERFILE:-shop/Dockerfile}" ${SHOP_BUILD_ARGS:-} \
      --provenance=false --sbom=false -t "warehouse-shop:$VERSION" --load .
    docker save "warehouse-shop:$VERSION" | gzip -6 >"$OUT/shop-image-$arch.tar.gz"
  fi
done

(
  cd "$OUT"
  shopt -s nullglob
  files=(VERSION)
  for f in install.sh install-shop.sh ims-server.tar.gz shop-server.tar.gz ims-image-*.tar.gz shop-image-*.tar.gz; do
    [[ -f "$f" ]] && files+=("$f")
  done
  sha256sum "${files[@]}" >SHA256SUMS
)
ls -lh "$OUT"
