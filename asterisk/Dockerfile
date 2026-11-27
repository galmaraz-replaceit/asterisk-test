FROM ubuntu:24.04 AS builder
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential pkg-config curl ca-certificates bzip2 patch python3 \
    uuid-dev libxml2-dev libsqlite3-dev libjansson-dev libssl-dev libedit-dev libncurses-dev \
    && rm -rf /var/lib/apt/lists/*
ENV ASTERISK_VERSION=18.26.4
WORKDIR /usr/src/asterisk
RUN curl -fsSL --retry 3 \
      "https://downloads.asterisk.org/pub/telephony/asterisk/releases/asterisk-${ASTERISK_VERSION}.tar.gz" \
      -o /tmp/asterisk.tar.gz \
    && echo 'a17f511bfa092c8fa9eccd3a5ecf5f728ccdcf2b1a04d2c06e7177d96c3c9ee1  /tmp/asterisk.tar.gz' | sha256sum -c - \
    && tar -xzf /tmp/asterisk.tar.gz --strip-components=1 \
    && rm /tmp/asterisk.tar.gz
RUN ./configure --prefix=/usr --sysconfdir=/etc --localstatedir=/var \
      --libdir=/usr/lib --with-pjproject-bundled \
    && make menuselect.makeopts \
    && menuselect/menuselect --disable BUILD_NATIVE \
      --disable-category MENUSELECT_CORE_SOUNDS \
      --disable-category MENUSELECT_MOH \
      --disable-category MENUSELECT_EXTRA_SOUNDS menuselect.makeopts \
    && make -j4 \
    && make install DESTDIR=/opt/asterisk
RUN install -d /opt/asterisk/etc/asterisk \
    && for config in acl ccss cdr cel features indications pjproject udptl; do \
      install -m 644 "configs/samples/${config}.conf.sample" \
        "/opt/asterisk/etc/asterisk/${config}.conf"; \
    done
FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive ASTERISK_VERSION=18.26.4
RUN apt-get update && apt-get install -y --no-install-recommends \
    gettext-base ca-certificates libedit2 libjansson4 libsqlite3-0 libssl3t64 \
    libxml2 libuuid1 libncurses6 libtinfo6 libstdc++6 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=builder /opt/asterisk/usr/ /usr/
COPY --from=builder /opt/asterisk/var/lib/asterisk/ /var/lib/asterisk/
COPY --from=builder /opt/asterisk/etc/asterisk/ /etc/asterisk/
RUN ldconfig && mkdir -p /etc/asterisk /var/lib/asterisk /var/spool/asterisk /var/log/asterisk /var/run/asterisk \
    && test "$(asterisk -V)" = "Asterisk ${ASTERISK_VERSION}"
COPY asterisk/templates /opt/lab/templates
COPY asterisk/entrypoint.sh /opt/lab/entrypoint.sh
RUN chmod +x /opt/lab/entrypoint.sh
EXPOSE 5060/udp 10000-10039/udp
ENTRYPOINT ["/opt/lab/entrypoint.sh"]
