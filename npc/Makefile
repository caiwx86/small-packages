# Copyright (C) 2024-2025 Duan <duan@d-jy.net>

include $(TOPDIR)/rules.mk

PKG_NAME:=npc
PKG_VERSION:=0.35.9
PKG_RELEASE:=1
PKG_LICENSE:=Apache-2.0
PKG_MAINTAINER:=Duan <duan@d-jy.net>
PKG_BUILD_DIR:=$(BUILD_DIR)/$(PKG_NAME)-$(PKG_VERSION)

NPS_URL=https://github.com/djylb/nps

NPC_ARCH:=
ifeq ($(ARCH),x86_64)
	NPC_ARCH:=amd64
endif
ifeq ($(ARCH),i386)
	NPC_ARCH:=386
endif
ifeq ($(ARCH),aarch64)
	NPC_ARCH:=arm64
endif
ifeq ($(findstring armv8,$(BOARD)),armv8)
	NPC_ARCH:=arm64
endif
ifeq ($(ARCH),arm)
	ifeq ($(BOARD),bcm53xx)
		NPC_ARCH:=arm_v6
	else ifeq ($(BOARD),kirkwood)
		NPC_ARCH:=arm_v5
	else
		NPC_ARCH:=arm_v7
	endif
endif
ifeq ($(filter mipsel,$(ARCH)),mipsel)
	NPC_ARCH:=mipsle_softfloat
endif
ifeq ($(filter mips64el,$(ARCH)),mips64el)
	NPC_ARCH:=mips64le
endif
ifeq ($(filter mips64,$(ARCH)),mips64)
	NPC_ARCH:=mips64
endif
ifeq ($(filter mips,$(ARCH)),mips)
	NPC_ARCH:=mips_softfloat
endif
ifeq ($(filter loongarch64,$(ARCH)),loongarch64)
	NPC_ARCH:=loong64
endif
ifeq ($(filter riscv64,$(ARCH)),riscv64)
	NPC_ARCH:=riscv64
endif

PKG_SOURCE:=linux_$(NPC_ARCH)_client.tar.gz
PKG_SOURCE_URL:=$(NPS_URL)/releases/download/v$(PKG_VERSION)/

# === NPC_HASH_TABLE_START ===
NPC_HASHES:= \
  amd64=52284a76cee02e5effd36b7bbe5961fd01c2c16989c0b9c048bc6cc1199fd506 \
  386=cc012af92cb99bf1f68f3d6ea63a0347ff8f811b056f74f092f11b2d00b0cdc1 \
  arm64=417a22113e3bb99e15eae6cbcf3db0bd55f329a331f8c36da1e602007a6deeff \
  arm_v7=d9512a8633c95cafd3f7da3ad606a1317642298ec41cb60d4cbd2399d871a691 \
  arm_v6=f0cbfb3bfbc327c1c9273ddfb1abdcabfbc57c09267154d8fff74545e55ccb5d \
  arm_v5=c06a788d18b4451e187a015bd8b5d8d3cf74626fff3ccbc7d58827cdc7142550 \
  mips_softfloat=4507a8958dd98adc7e386415cd16f659bae74f66c237702ae00efc837f69a9ab \
  mipsle_softfloat=25cef98663905a96da3e2422a9208a006db52301bf8cc7ee98c788ee55f78f93 \
  mips64=09d1b0a1000d42d946a5baf517ca5c9408200c20b2f72996725a9a274222d2e9 \
  mips64le=4daa104cab6f6dcb301a9bc3c1e3512b013a85cd7bbc6b4e06e9ea00d679ce01 \
  loong64=53f33c389d972d625388e8b99f17c35b298e6d2774d0f0bee36ecefaabf50448 \
  riscv64=432738472dc08d038b0dcbe9389ee02a2569f0cb383eb10c8d0846f52c36e0f0
# === NPC_HASH_TABLE_END ===

PKG_HASH:=$(strip $(foreach pair,$(NPC_HASHES), $(if $(findstring $(NPC_ARCH),$(pair)),$(word 2, $(subst =, ,$(pair))))))

include $(INCLUDE_DIR)/package.mk

define Package/$(PKG_NAME)
	SECTION:=net
	CATEGORY:=Network
	TITLE:=NPC Client (precompiled for $(NPC_ARCH))
	URL:=$(NPS_URL)
endef

define Package/$(PKG_NAME)/description
NPC is a fast reverse proxy client to expose local servers through NAT/firewall.
This package uses the precompiled binary for the $(NPC_ARCH) architecture.
endef

define Build/Compile
	mkdir -p $(PKG_BUILD_DIR)
	tar -xzf $(DL_DIR)/$(PKG_SOURCE) -C $(PKG_BUILD_DIR)
endef

define Package/$(PKG_NAME)/install
	$(INSTALL_DIR) $(1)/usr/bin
	$(INSTALL_BIN) $(PKG_BUILD_DIR)/$(PKG_NAME) $(1)/usr/bin/$(PKG_NAME)
endef

$(eval $(call BuildPackage,$(PKG_NAME)))
