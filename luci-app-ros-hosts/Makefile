include $(TOPDIR)/rules.mk

PKG_NAME:=luci-app-ros-hosts
PKG_VERSION:=1.0
PKG_RELEASE:=8

include $(INCLUDE_DIR)/package.mk

define Package/luci-app-ros-hosts
	SECTION:=luci
	CATEGORY:=LuCI
	SUBMENU:=3. Applications
	TITLE:=LuCI support for RouterOS hostname sync (JavaScript)
	DEPENDS:=+luci-base +umdns
	PKGARCH:=all
endef

define Package/luci-app-ros-hosts/description
	Merge hostnames from MikroTik RouterOS DHCP leases, umdns mDNS
	announcements and manual MAC mappings into OpenWrt /etc/ethers so LuCI
	host hints display names for Windows, random-MAC and static-IP clients on
	a side-router setup. Unnamed devices are identified offline from a local
	full IEEE OUI dictionary and tagged as MAC-identified; offline devices
	without an IP are hidden by default. Manual names are mirrored to
	/etc/ros_hosts.backup and registered as sysupgrade keep files, so they
	survive firmware upgrades and are restored automatically when the package
	is reinstalled. Pure shell backend + JavaScript LuCI views, no Lua,
	OpenWrt 24.10 and 25.12.
endef

define Package/luci-app-ros-hosts/conffiles
/etc/config/ros_hosts
endef

define Build/Compile
endef

define Package/luci-app-ros-hosts/install
	$(INSTALL_DIR) $(1)/etc/config $(1)/etc/init.d $(1)/usr/bin
	$(INSTALL_CONF) ./files/etc/config/ros_hosts $(1)/etc/config/ros_hosts
	$(INSTALL_BIN) ./files/etc/init.d/ros_hosts $(1)/etc/init.d/ros_hosts
	$(INSTALL_BIN) ./files/usr/bin/ros_hosts_sync $(1)/usr/bin/ros_hosts_sync
	$(INSTALL_BIN) ./files/usr/bin/ros_hosts_api.sh $(1)/usr/bin/ros_hosts_api.sh
	$(INSTALL_BIN) ./files/usr/bin/ros_hosts_setname $(1)/usr/bin/ros_hosts_setname
	$(INSTALL_BIN) ./files/usr/bin/umdns-boot-check.sh $(1)/usr/bin/umdns-boot-check.sh
	$(INSTALL_BIN) ./files/usr/bin/ros_hosts_persist.sh $(1)/usr/bin/ros_hosts_persist.sh
	$(INSTALL_BIN) ./files/usr/bin/ros_hosts_oui.sh $(1)/usr/bin/ros_hosts_oui.sh

	$(INSTALL_DIR) $(1)/usr/share/ros_hosts
	$(INSTALL_DATA) ./files/usr/share/ros_hosts/oui.db $(1)/usr/share/ros_hosts/oui.db

	$(INSTALL_DIR) $(1)/lib/upgrade/keep.d
	$(INSTALL_DATA) ./files/lib/upgrade/keep.d/luci-app-ros-hosts $(1)/lib/upgrade/keep.d/luci-app-ros-hosts

	$(INSTALL_DIR) $(1)/usr/libexec/rpcd
	$(INSTALL_BIN) ./files/usr/libexec/rpcd/ros_hosts $(1)/usr/libexec/rpcd/ros_hosts

	$(INSTALL_DIR) $(1)/usr/share/luci/menu.d $(1)/usr/share/rpcd/acl.d
	$(INSTALL_DATA) ./files/usr/share/luci/menu.d/luci-app-ros-hosts.json $(1)/usr/share/luci/menu.d/luci-app-ros-hosts.json
	$(INSTALL_DATA) ./files/usr/share/rpcd/acl.d/luci-app-ros-hosts.json $(1)/usr/share/rpcd/acl.d/luci-app-ros-hosts.json

	$(INSTALL_DIR) $(1)/www/luci-static/resources/view/ros_hosts
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/ros_hosts/overview.js $(1)/www/luci-static/resources/view/ros_hosts/overview.js
	$(INSTALL_DATA) ./htdocs/luci-static/resources/view/ros_hosts/log.js $(1)/www/luci-static/resources/view/ros_hosts/log.js
endef

define Package/luci-app-ros-hosts/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || {
	/usr/bin/ros_hosts_persist.sh --install
	/usr/bin/umdns-boot-check.sh --install
	/etc/init.d/rpcd restart >/dev/null 2>&1
}
exit 0
endef

define Package/luci-app-ros-hosts/postrm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || {
	/usr/bin/ros_hosts_persist.sh --uninstall
	/usr/bin/umdns-boot-check.sh --uninstall
	/etc/init.d/rpcd restart >/dev/null 2>&1
}
exit 0
endef

$(eval $(call BuildPackage,luci-app-ros-hosts))
