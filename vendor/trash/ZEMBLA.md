# Windows 整部作品回收保护

本目录取自 crates.io 发布的 trash 5.3.0，保留原 MIT 许可。仅修改 src/windows.rs。
上游的 delete 接受 Windows 永久删除后返回的成功状态。整部作品使用新增的
TrashContext::recycle_only，在 PreDeleteItem 中核对 TSF_DELETE_RECYCLE_IF_POSSIBLE，
没有该标志就以 COPYENGINE_E_RECYCLE_FORCE_NUKE 中止，禁止永久删除。
原有接口与其他平台保持上游行为。升级时需检查上游支持情况并重跑 storage 的
trash_recent_checks_identity_and_lock_before_recycling_the_whole_folder 测试。
