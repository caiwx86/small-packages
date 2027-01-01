# OxiDNS OpenWrt Package

高性能 DNS 策略编排引擎的 OpenWrt 包。

## 功能

- UDP/TCP/DoT/DoQ/DoH DNS 服务
- 灵活的策略路由和转发
- DNS 缓存和 TTL 管理
- 回退和负载均衡
- 本地应答和域名改写
- Prometheus 指标导出
- WebUI 管理界面
  
## 链接

https://github.com/svenshi/oxidns.git

## 依赖

- 运行时依赖 OpenWrt 时区数据包 `zoneinfo-core`、`zoneinfo-asia`。
  OxiDNS 通过 `jiff` 解析 IANA 时区名（如 `Asia/Shanghai`），缺了时区数据会导致
  cron 插件解析调度失败、进程无法启动；包已声明依赖，安装时会自动拉取。

## sysupgrade 保留项

- 安装时会写入 `/lib/upgrade/keep.d/oxidns`，内容为两个学习成果文件的路径：
  `/etc/oxidns/custom_rules/learned_proxy.txt` 与 `learned_direct.txt`。
  整机 sysupgrade 升级时会自动保留它们，无需手动修改 `/etc/sysupgrade.conf`。
  目录本身与其中的 `.lock` 锁文件刻意不在保留清单中（锁文件不应跨升级保留）。
