# Build for QNX 8.0 on x86_64 (QEMU). For a Raspberry Pi use ARCH=aarch64le.
ARCH ?= x86_64
CC = qcc -Vgcc_nto$(ARCH)
CFLAGS = -O2 -Wall

all: periodic hog
periodic: periodic.c
	$(CC) $(CFLAGS) -o $@ $<
hog: hog.c
	$(CC) $(CFLAGS) -o $@ $<
clean:
	rm -f periodic hog
