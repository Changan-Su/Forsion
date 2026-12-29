# What a sandbox of an account is expected to bring along, for tests that need a real Linux (scripts/lib/fake-e2b.mjs, `container`).
FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-pip python3-venv build-essential git curl ca-certificates jq ripgrep zip unzip sudo procps util-linux nodejs npm && rm -rf /var/lib/apt/lists/*
RUN pip3 install --no-cache-dir --break-system-packages python-docx==1.1.2 python-pptx==1.0.2 openpyxl==3.1.5 pypdf==5.1.0 reportlab==4.2.5
RUN useradd -m -s /bin/bash user && echo 'user ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/user && mkdir /work && chown user:user /work
WORKDIR /home/user
