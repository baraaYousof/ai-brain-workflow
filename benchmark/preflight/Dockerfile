FROM mirror.gcr.io/library/busybox:1.37.0@sha256:9532d8c39891ca2ecde4d30d7710e01fb739c87a8b9299685c63704296b16028

COPY probe.sh /usr/local/bin/brain-isolation-probe
RUN chmod 0555 /usr/local/bin/brain-isolation-probe

USER 65532:65532
WORKDIR /workspace
ENTRYPOINT ["/usr/local/bin/brain-isolation-probe"]
CMD []
