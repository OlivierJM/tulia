# Build context: tests/fixtures. Target server for integration tests: Ubuntu 24.04 with sshd, sudo and the base tools a fresh
# Lightsail instance has. Keys are injected at container start (see entrypoint.sh).
FROM ubuntu:24.04
ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
 && apt-get install -y -q --no-install-recommends openssh-server sudo ca-certificates curl acl cron rsync \
      procps iproute2 tar gzip less \
 && rm -rf /var/lib/apt/lists/* \
 && mkdir -p /run/sshd \
 && echo 'ubuntu ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/90-ubuntu && chmod 440 /etc/sudoers.d/90-ubuntu \
 && sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication no/' /etc/ssh/sshd_config \
 && ssh-keygen -A
COPY ubuntu-target/entrypoint.sh /usr/local/bin/entrypoint.sh
# The stand-in systemctl is diverted, so installing the systemd package later (Tulia's setup pulls it
# in through software-properties-common and PHP) puts the real binary at /usr/bin/systemctl.distrib
# instead of overwriting the stand-in.
RUN dpkg-divert --local --rename --add /usr/bin/systemctl
COPY ubuntu-target/systemctl-shim.sh /usr/bin/systemctl
RUN chmod 755 /usr/local/bin/entrypoint.sh /usr/bin/systemctl
EXPOSE 22
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
