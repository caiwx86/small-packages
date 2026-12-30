# luci-app-ros-hosts

让 **OpenWrt 旁路由**正确显示局域网设备名称的 LuCI 插件：从 MikroTik RouterOS 主路由的 DHCP 租约、umdns 的 mDNS 广播以及手工 MAC 映射中汇总主机名，写入 `/etc/ethers`，使 LuCI 的 host hints 能显示 Windows、随机 MAC、静态 IP 设备的可读名称。

典型拓扑：

```
Internet ── [RouterOS 主路由 10.0.10.1 / DHCP] ── LAN
                                                  │
                                          [OpenWrt 旁路由 10.0.10.2]
                                          （不开 DHCP，仅做网关/插件）
```

旁路由自己不发 DHCP，LuCI 的 `rpcd-mod-luci getHostHints` 主要读 `/etc/ethers`、UCI 静态绑定、DHCP 租约和 umdns，并不会向 RouterOS 反查 PTR 记录——所以主路由知道的名字，旁路由看不到。这个插件补的就是这一段。

## 特性

- **多源合并**：RouterOS API 租约 `host-name` / `comment`、umdns mDNS 名称、手工命名、本地 OUI 词典，优先级 `手工命名 > ROS host-name > mDNS > ROS comment > MAC 词典识别`。
- **MAC 词典识别**：未知设备按 MAC 前 3 字节（OUI）查本地词典得到厂商标签，名称带 `[MAC]` 标注、来源显示「MAC 识别」，不会冒充设备真实上报的主机名；内置全量 IEEE OUI 精简词典（开箱即用），并支持自定义词典与完整 IEEE `oui.txt`。
- **隐藏离线设备**：默认只显示有 IP 的在线设备（无 IP 的不写入 `/etc/ethers` 与设备下拉框）；手工命名仍保存在 UCI 与升级备份中，设备上线后自动恢复显示。可在页面关闭该选项以显示所有已知 MAC。
- **过滤伪名**：自动丢弃 MAC 式名称、纯十六进制串、反 DNS 式 `10-0-10-6`、UUID 噪音等无可读信息的名字。
- **手工命名**：LuCI 页面可按已发现设备的 IP / MAC 下拉选择，输入设备名或机型备注（支持中文、空格），立即生效。
- **同步日志与手动同步**：记录每轮来源计数与 `+ 新增 / ~ 改名 / - 移除` diff，可随时手动触发同步。
- **umdns 自愈**：开机检查 umdns 是否启用、绑定 lan 并注册 ubus，异常时自动修复；安装时自动写入 `/etc/rc.local`。
- **升级不丢命名**：手工命名镜像到独立备份并注册为 sysupgrade 保留文件，系统升级后重装插件自动恢复（见下文）。
- **纯 shell + JavaScript，无 Lua**：LuCI 用 JS 视图、后端用 rpcd 脚本插件，兼容 OpenWrt 24.10 / 25.12。

## 兼容性与依赖

| 项 | 说明 |
|---|---|
| 目标固件 | OpenWrt 24.10 / 25.12 |
| 实机验证 | 25.12 系固件（uwsgi + nginx + Vantage 主题） |
| 运行时 | BusyBox ash / awk / nc / hexdump、jshn.sh、uci、ubus、procd |
| 包依赖 | `luci-base`、`umdns` |
| 不需要 | Lua、luci-compat、OpenWrt 自带 DHCP 服务、自建 Web 服务 |

## 安装

### 1. 编译 ipk

把本仓库放到 OpenWrt SDK / buildroot 的 `package/luci-app-ros-hosts/`，然后：

```sh
make package/luci-app-ros-hosts/compile V=s
# 产物通常位于 bin/packages/<arch>/base/luci-app-ros-hosts_1.0-8_all.ipk
```

### 2. 安装并启用

```sh
opkg install luci-app-ros-hosts_1.0-8_all.ipk
/etc/init.d/ros_hosts enable
/etc/init.d/ros_hosts start
```

`postinst` 会自动注册升级保留条目、写入 `/etc/rc.local` 并重启 `rpcd`。**重启 rpcd 会让当前 LuCI 会话失效，安装后重新登录一次即可**；若侧边栏仍未出现菜单，清一下该站点的 `localStorage`（部分主题会缓存导航）。

菜单位置：`网络 (Network) → RouterOS 主机名同步`，子页 `同步日志`。

### 3. RouterOS 侧准备

开启 API 服务并创建只读账号（插件只需要读 `/ip/dhcp-server/lease/print`）：

```routeros
/user/add name=api password=<密码> group=read
/ip/service/set api address=10.0.10.2/32 disabled=no
```

若 `read` 组权限不足可改用 `full`（建议随后按最小权限收紧）。然后在 LuCI 页面（或 UCI）填入 `ros_host`、`ros_port`、`ros_user`、`ros_password`。默认使用 8728 端口的 API；`transport=ssh` 作为可选备用通道，需要主路由开放 SSH 并配置密钥登录。

> 8728 是明文 API，仅建议在可信内网使用；`address` 建议限定为旁路由 IP。

## UCI 配置（`/etc/config/ros_hosts`）

| 选项 | 默认值 | 说明 |
|---|---|---|
| `enabled` | `1` | 是否启用定时同步 |
| `transport` | `api` | `api`（推荐）或 `ssh` |
| `ros_host` | `10.0.10.1` | 主路由地址 |
| `ros_port` | `8728` | RouterOS API 端口 |
| `ros_user` | `admin` | API 用户名 |
| `ros_password` | 空 | API 密码 |
| `interval` | `5` | 同步间隔（分钟） |
| `use_mdns` | `1` | 是否合并 umdns 名称 |
| `use_oui` | `1` | 是否按 MAC 词典识别未知设备 |
| `oui_tag` | `[MAC]` | MAC 识别名称的标注前缀（可自定义） |
| `show_online_only` | `1` | 仅显示在线（有 IP）设备；设为 `0` 则显示所有已知 MAC |
| `extra_hosts` | 空 | 手工命名，多行 `MAC 名称` |
| `extra_hosts_seen` | 自动生成 | 命名状态哨兵，请勿手动删除 |

`extra_hosts` 由页面的「设备手工命名」维护，一般无需手工编辑；命令行方式：

```sh
/usr/bin/ros_hosts_setname --set C0:49:43:1D:4E:4D "中兴 Mesh 节点 客厅"
/usr/bin/ros_hosts_setname --delete C0:49:43:1D:4E:4D
/usr/bin/ros_hosts_setname --list
```

## MAC 厂商词典与设备识别

没有 DHCP 主机名、也不广播 mDNS 的设备，可以按 MAC 前 3 字节（IEEE OUI）查本地词典得到厂商标签。全过程离线，不联网、不查询外部 API。

**「特殊标注」体现在三处**，避免把推测出来的厂商名当成设备真实上报的主机名：

1. 写入 `/etc/ethers` 的名称带可配置前缀，默认 `[MAC]`，格式 `[MAC]<厂商>-<MAC后4位>`，例如 `[MAC]Xiaomi-B68A`、`[MAC]Lumi-D026`。
2. 设备清单 `/tmp/ros_hosts.devices` 的来源字段为 `oui`，LuCI 下拉框显示「MAC 识别」。
3. 优先级最低：手工命名、ROS 租约名、mDNS、租约 comment 任一存在时都不会使用词典结果；用户给该 MAC 手工命名后标注名称立即被替换，删除手工命名后自动恢复。

本地管理地址（随机 MAC，IEEE 不分配 OUI）无法查到厂商，标注为 `Local`，例如 `[MAC]Local-EF70`。

### 词典来源

按以下顺序加载，**后面的覆盖前面的同名 OUI**：

| 来源 | 路径 | 说明 |
|---|---|---|
| 内置 | `/usr/share/ros_hosts/oui.db` | 插件自带全量 IEEE MA-L OUI 精简词典（短厂商标签，开箱即用；含常见消费/物联网厂商优先映射） |
| IEEE 完整数据 | `/etc/ros_hosts.oui.txt` | 可选；直接放 IEEE 官方 `oui.txt`（`00-00-00 (hex) Vendor` 格式）即自动解析 |
| 自定义 | `/etc/ros_hosts.oui` | 优先级最高；可在 LuCI 页面「MAC 厂商词典」文本框直接编辑 |

自定义词典每行 `OUI|厂商标签`，OUI 可写 `54EF44`、`54:EF:44` 或 `54-EF-44`；`#` 开头为注释，非法行自动忽略：

```
# 我的词典
54EF44|绿米 Lumi 网关
C04943|中兴 ZTE
```

页面点击「保存词典并重新识别」会写入 `/etc/ros_hosts.oui`、重建缓存并立即同步。也可命令行操作：

```sh
/usr/bin/ros_hosts_oui.sh --status          # 各来源与总条数
/usr/bin/ros_hosts_oui.sh --vendors         # 查看合并后的 OUI|厂商
printf '54EF44|绿米 网关\n' | /usr/bin/ros_hosts_oui.sh --set
printf '54:EF:44:85:D0:26\n' | /usr/bin/ros_hosts_oui.sh --lookup
```

状态栏「MAC 识别: N 台（词典 M 条，标注 [MAC]）」可确认生效情况；日志 `sources:` 行含 `oui=N`。**识别结果是生成物**，不写入 `extra_hosts`、也不进入升级备份，系统升级后由同一份词典重新生成。

## 系统升级后保持自定义命名

这是本插件的显式设计目标。升级时真正会消失的不是 `/etc/ethers`（每轮同步重新生成），而是插件文件本身，以及可能被覆盖的 `/etc/config/ros_hosts`。

### 机制

1. **双份数据**：手工命名以 UCI `extra_hosts` 为运行时数据源，同时由 `ros_hosts_persist.sh` 镜像到 `/etc/ros_hosts.backup`（纯文本，每行 `MAC 名称`）。
2. **两种升级保留机制**：安装时幂等往 `/etc/sysupgrade.conf` 追加 `/etc/config/ros_hosts` 与 `/etc/ros_hosts.backup`，并安装 `/lib/upgrade/keep.d/luci-app-ros-hosts`；`/etc/config/ros_hosts` 同时是 ipk 的 conffile。可用 `sysupgrade -l | grep ros_hosts` 验证。
3. **自动回填**：`postinst --install`、每次定时/手动同步、`setname` 提交后都会执行 `--check`。若检测到配置被重置（无命名且哨兵丢失），则从备份写回 UCI、提交并记日志，随后 `/etc/ethers` 自然恢复。
4. **避免误复活**：BusyBox uci 会把设为空的 option 直接删除，因此用 `extra_hosts_seen` 哨兵区分「用户主动删光命名」与「配置丢失」，前者不会从备份恢复。

### 升级步骤

```sh
# 升级时勾选「保留配置」；命令行加 -k 可把已安装包列表一并写入备份
sysupgrade -k openwrt-xxx-sysupgrade.bin

# 升级后重新安装 ipk：
opkg install luci-app-ros-hosts_1.0-8_all.ipk
/etc/init.d/ros_hosts enable && /etc/init.d/ros_hosts start
```

安装钩子在 `rpcd` 重启前完成命名恢复，无需重新命名。页面状态栏会显示「升级保护: 已启用（备份 N 条）」，也可用 `/usr/bin/ros_hosts_persist.sh --status` 查看。

### 边界

- 显式 `sysupgrade -n`（不保存配置）会丢弃所有文件，任何插件都无法保护；如需跨全新刷机保留命名，请自行备份 `/etc/ros_hosts.backup` 并在装好插件后放回该路径再执行一次 `--check`。
- 升级后插件二进制与 JS 视图不随配置保留，**必须重新安装 ipk**；`sysupgrade -k` 生成的 `/etc/backup/installed_packages.txt` 可配合固件选择器把包一并装回。
- 卸载插件（`postrm`）只移除升级保留条目，会保留 `/etc/ros_hosts.backup` 中的命名数据。

## 命令行参考

| 命令 | 用途 |
|---|---|
| `/usr/bin/ros_hosts_sync` | 立即同步一次 |
| `/usr/bin/ros_hosts_sync --status` | 上次同步时间与条目数 |
| `/usr/bin/ros_hosts_sync --inventory` | 已知设备 `MAC\|IP\|NAME\|SOURCE` |
| `/usr/bin/ros_hosts_sync --daemon 5` | 守护模式（由 procd 拉起） |
| `/usr/bin/ros_hosts_api.sh HOST PORT USER PASS` | 直接查询 ROS API，输出 `MAC\|IP\|HOSTNAME\|COMMENT` |
| `/usr/bin/ros_hosts_persist.sh --check\|--install\|--uninstall\|--status` | 命名备份、升级保留条目与状态 |
| `/usr/bin/ros_hosts_oui.sh --load\|--status\|--lookup\|--get\|--set\|--vendors` | 本地 OUI 词典加载、查询与编辑 |
| `/usr/bin/umdns-boot-check.sh --check\|--wait=60\|--install\|--uninstall` | umdns 开机自检与自愈 |

后端动作通过 rpcd 脚本插件暴露为 ubus 对象 `ros_hosts`（LuCI 页面即通过它调用）：

| 方法 | 说明 |
|---|---|
| `status` | 同步状态、设备数、命名数、umdns、升级保护与 MAC 识别统计 |
| `sync` | 触发一次同步 |
| `inventory` | 设备清单（用于命名下拉框） |
| `names` / `setname` / `delname` | 手工命名读写 |
| `log_data` / `log_clear` | 日志读取与清空 |
| `umdns_status` | umdns 启用/运行状态 |
| `oui_get` / `oui_set` | 读取 / 保存自定义 OUI 词典（保存后立即同步） |

```sh
ubus call ros_hosts status
ubus call ros_hosts setname '{"mac":"C0:49:43:1D:4E:4D","name":"客厅 NAS"}'
```

### 生成的文件

| 路径 | 说明 |
|---|---|
| `/etc/ethers` | LuCI host hints 读取的 `MAC 名称` 列表 |
| `/etc/ros_hosts.backup` | 手工命名的升级保留副本 |
| `/etc/ros_hosts.oui` | 自定义 OUI 词典（页面可编辑） |
| `/etc/ros_hosts.oui.txt` | 可选 IEEE 完整 OUI 数据 |
| `/tmp/ros_hosts.oui.cache` | 合并后的归一化词典缓存 `OUI\|厂商` |
| `/tmp/ros_hosts.log` | 同步日志（滚动 300 行） |
| `/tmp/ros_hosts.state` | 上次同步时间与条目数 |
| `/tmp/ros_hosts.devices` | 设备清单（MAC/IP/名称/来源） |
| `/tmp/ros_hosts.lock` | `mkdir` 原子锁目录，内含 owner PID |

## 排障

| 现象 | 排查 |
|---|---|
| 菜单不显示 | 重新登录 LuCI；清除该站点 `localStorage`；确认 `/usr/share/luci/menu.d/luci-app-ros-hosts.json` 与 ACL 文件存在 |
| 设备无名称 | `ubus call ros_hosts status`、`tail -30 /tmp/ros_hosts.log`、`ubus call luci-rpc getHostHints`；看 `sources:` 行是否拉到租约 |
| ROS 连不上 | 检查 8728 端口、`ros_password`、`/ip/service/print`；API 超时会快速失败并保留现有 `/etc/ethers` |
| mDNS 名称缺失 | `/usr/bin/umdns-boot-check.sh --check`；确认 `ubus list umdns` 与 `umdns.@umdns[-1].network` 含 `lan` |
| 命名没生效 | `ros_hosts_setname --list` 与 `/etc/ethers` 对照；页面「升级保护」是否为「已启用」 |
| 未知设备没有 MAC 标注 | `ros_hosts_oui.sh --status` 看词典条数；确认 `use_oui=1`；`grep 'sources:' /tmp/ros_hosts.log` 看 `oui=` 计数；OUI 未收录时可在页面自定义词典补一行 |

## 已知限制

- 静态 IP 且既不上报 DHCP 租约、也不广播 mDNS 的设备，只能通过页面手工命名。
- 休眠中的手机/物联网设备可能不回应 mDNS 查询，名称会在设备唤醒后随下一轮同步出现。
- 中兴 Mesh 等设备会广播 MAC 式伪名，已被过滤，如需显示请手工命名。
- 本地管理地址（随机/私有 MAC）没有 IEEE 厂商分配，词典只能标注为 `Local`；内置全量 IEEE MA-L 词典已覆盖绝大多数正式分配 OUI，个别未收录或需中文备注的厂商可在自定义词典补充。
- MAC 词典结果只是厂商标签，不是设备主机名；`[MAC]` 标注即为区分二者，请勿把它当作设备型号。
- `ssh` 通道为备用方案，需主路由开启 SSH 并配置密钥；推荐始终使用 `api`。

## 目录结构

```
Makefile
files/etc/config/ros_hosts                  UCI 默认配置
files/etc/init.d/ros_hosts                 procd 定时同步服务
files/lib/upgrade/keep.d/...               sysupgrade 保留条目
files/usr/bin/ros_hosts_api.sh             纯 shell RouterOS API 客户端
files/usr/bin/ros_hosts_sync               多源合并与 /etc/ethers 生成
files/usr/bin/ros_hosts_setname            手工命名
files/usr/bin/ros_hosts_persist.sh         升级保留与命名自愈
files/usr/bin/ros_hosts_oui.sh             本地 OUI 词典加载与查询
files/usr/bin/umdns-boot-check.sh          umdns 开机自检
files/usr/libexec/rpcd/ros_hosts           rpcd 脚本插件（ubus 对象）
files/usr/share/ros_hosts/oui.db           内置 OUI 词典
files/usr/share/luci/menu.d/*.json         LuCI 菜单
files/usr/share/rpcd/acl.d/*.json          ACL 授权
htdocs/luci-static/resources/view/ros_hosts/  JS 视图（overview / log）
```
