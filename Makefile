# Nadi - build
#
#   Linux / WSL (development):   make            -> build/
#   QNX 8.0 target (aarch64, e.g. Raspberry Pi 5):
#       source ~/qnx800/qnxsdp-env.sh
#       make TARGET=qnx ARCH=aarch64le          -> build-qnx-aarch64le/
#   QNX 8.0 in QEMU (x86_64):
#       make TARGET=qnx ARCH=x86_64             -> build-qnx-x86_64/
#
#   make eval     run the 350-mission scoreboard (host)
#   make train    regenerate the classifier from training missions (host)
#   make baseline physics twin vs learned model vs redline (host)

TARGET ?= host
ARCH   ?= aarch64le

ifeq ($(TARGET),qnx)
  CC      = qcc
  CFLAGS  = -Vgcc_nto$(ARCH) -O2 -Wall -std=gnu11 -D_QNX_SOURCE
  LDLIBS  = -lm -lsocket -lslog2 -lsecpol
  OUT     = build-qnx-$(ARCH)
else
  CC     ?= gcc
  CFLAGS  = -O2 -Wall -Wextra -Wno-unused-parameter -std=gnu11 -pthread
  LDLIBS  = -lm -lrt -pthread
  OUT     = build
endif

CORE = src/core/engine_model.c src/core/scenario.c src/core/detector.c src/core/diag.c
RT   = src/rt/rt.c
HDRS = $(wildcard src/core/*.h src/rt/*.h)

PROGS = nadi_super nadi_engine nadi_twin nadi_diag nadi_bridge nadi_ctl nadi_eval

all: $(addprefix $(OUT)/,$(PROGS))

$(OUT):
	mkdir -p $(OUT)

$(OUT)/nadi_eval: src/tools/nadi_eval.c $(CORE) $(HDRS) | $(OUT)
	$(CC) $(CFLAGS) -o $@ src/tools/nadi_eval.c $(CORE) $(LDLIBS)

$(OUT)/nadi_baseline: src/tools/nadi_baseline.c $(CORE) $(HDRS) | $(OUT)
	$(CC) $(CFLAGS) -o $@ src/tools/nadi_baseline.c $(CORE) $(LDLIBS)

$(OUT)/%: src/rt/%.c $(CORE) $(RT) $(HDRS) | $(OUT)
	$(CC) $(CFLAGS) -o $@ $< $(CORE) $(RT) $(LDLIBS)

eval: $(OUT)/nadi_eval
	mkdir -p results
	$(OUT)/nadi_eval -n 350 -s 1 -c results/test_runs.csv | tee results/test_scoreboard.txt
	python3 tools/export_scoreboard.py results/test_runs.csv web/data/scoreboard.json

campaign: $(OUT)/nadi_eval
	mkdir -p results/campaign
	$(OUT)/nadi_eval -n 1000 -s 1 -c results/campaign/missions_1000.csv | tee results/campaign/scoreboard_1000.txt
	$(OUT)/nadi_eval -n 500 -s 20001 -F 0 -c results/campaign/healthy_500.csv | tee results/campaign/healthy_500.txt
	python3 tools/export_campaign.py results/campaign/missions_1000.csv results/campaign/healthy_500.csv web/data/campaign.json

# physics twin vs a learned model vs redline (results/baseline/)
baseline: $(OUT)/nadi_baseline
	python3 tools/baseline_compare.py $(OUT)/nadi_baseline results/baseline

train: $(OUT)/nadi_eval
	$(OUT)/nadi_eval -n 700 -s 100000 -f $(OUT)/features.csv > /dev/null
	python3 tools/train_classifier.py $(OUT)/features.csv src/core/diag_weights.h web/data/ml.json
	$(MAKE) all

run: all
	$(OUT)/nadi_super -d web

clean:
	rm -rf build build-qnx-*

.PHONY: campaign baseline all eval train run clean
