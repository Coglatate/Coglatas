FROM mcr.microsoft.com/playwright:v1.64.0-noble@sha256:bc72a8df40831ded821e3cbc79c318c21b44d6e51dff9fd89ace7a8249c5b462

RUN <<'INSTALL'
set -eu
snapshot=20261226T000000Z
export DEBIAN_FRONTEND=noninteractive
test "$(dpkg --print-architecture)" = amd64
mkdir -p /usr/local/share/coglatas-ime
printf '%s\n' "$snapshot" > /usr/local/share/coglatas-ime/ubuntu-snapshot
cat > /usr/local/share/coglatas-ime/packages <<'PACKAGES'
dbus-daemon 1.14.10-4ubuntu4.2 586884fbc41a5aaadbb90ceb32ce9acce926d32c4eec25e0481bf83009a97d88
ibus 1.5.29-2 5c6c0af5583353bdcf18369e72afdf410c7dad23668919a6a006e7eaef043e61
ibus-gtk3 1.5.29-2 c2602a2c2edc6e305a98f3a683af35f89fcc9dba3cd6aff8582ffb414f85d817
ibus-mozc 2.28.4715.102+dfsg-2.2build7 fa57296083857f119ac175d1ede072cad1f2cacdac359b9bf2e7c7a6f5246488
libglib2.0-bin 2.80.0-6ubuntu3.10 0c60e75d4b5acadc44196bc9fd07eb15d6921c6d4f0a43406f028ed3c8aa458d
libxdo3 1:3.20160805.1-5build1 3506c2824a74255439813f824a1629387452d52c6efd6d7916b8b54e458175e8
mozc-data 2.28.4715.102+dfsg-2.2build7 894f9d38a1f6b14afba85080fb6e89461ecfc703ec12efc0c5ee049d4e45f901
mozc-server 2.28.4715.102+dfsg-2.2build7 aa3729bd73f6fc54de3b919e108bd6343bd6c525abfac321215f22fa2f36b6d0
xauth 1:1.1.2-1build1 037e70571f39384e28c4ad0db07b44de11f0911ee6c02445560979b417012650
xdotool 1:3.20160805.1-5build1 58a202c74bce31ca2d72d4d514942a5ab6191932696adc5d21d909c9216b13cb
xvfb 2:21.1.12-1ubuntu1.9 2011271eabcc2eb460e99995c5ef26e46633e87d04f570e305b62f178f7b452c
PACKAGES
mkdir -p /tmp/native-ime-packages
chown _apt /tmp/native-ime-packages
cd /tmp/native-ime-packages
cat > ubuntu.sources <<'SOURCES'
Types: deb
URIs: https://archive.ubuntu.com/ubuntu/
Suites: noble noble-updates noble-security
Components: main universe
Signed-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg
SOURCES
apt_snapshot() {
  apt-get -o Dir::Etc::sourcelist=/tmp/native-ime-packages/ubuntu.sources \
    -o Dir::Etc::sourceparts=- --snapshot "$snapshot" "$@"
}
apt_snapshot update
while read -r package version digest; do
  apt_snapshot download "$package=$version" </dev/null
  set -- "${package}_"*.deb
  test "$#" -eq 1
  printf '%s  %s\n' "$digest" "$1" | sha256sum --check
done < /usr/local/share/coglatas-ime/packages
apt_snapshot install --yes --no-install-recommends --reinstall ./*.deb
while read -r package version digest; do
  test "$(dpkg-query --showformat='${Version}' --show "$package")" = "$version"
done < /usr/local/share/coglatas-ime/packages
rm -r /tmp/native-ime-packages /var/lib/apt/lists
INSTALL
