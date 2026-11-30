import { describe, expect, it } from "vitest";
import { isReadOnlyTool, nameWords } from "../src/mcp/readonly";

describe("isReadOnlyTool：外部工具是不是只读", () => {
  it("工具自己声明了就听它的", () => {
    expect(isReadOnlyTool("whatever", true)).toBe(true);
    expect(isReadOnlyTool("get_thing", false)).toBe(false);
  });

  it("没声明：名字里第一个认得的动词是「看」类就当只读", () => {
    for (const n of [
      "gitlab_get_job_log", "gitlab_list_projects", "gitlab_search_code", "fetch-doc", "search-user", "list-docs", "get-comments",
      "dbx_describe_table", "dbx_list_connections", "dbx_xxljob_console__preview_schedule", "dbx_ssh__ssh_task_status", "factory_describe",
      "getJobLog", "listProjects", "read_file", "sftp_stat", "dbx_ssh__sftp_read_file",
    ]) expect(isReadOnlyTool(n), n).toBe(true);
  });

  it("没声明：会改东西的、或者认不出来的，一律按「会写」处理", () => {
    for (const n of [
      "create-doc", "update-doc", "add-comments", "dbx_execute_query", "dbx_execute_batch", "dbx_add_connection", "dbx_close_session",
      "factory_run", "factory_ask", "gitlab_merge_pull", "send_message", "deleteFile", "something_weird", "",
    ]) expect(isReadOnlyTool(n), n).toBe(false);
  });

  it("拆词：下划线、连字符、驼峰", () => {
    expect(nameWords("gitlab_get_job_log")).toEqual(["gitlab", "get", "job", "log"]);
    expect(nameWords("fetch-doc")).toEqual(["fetch", "doc"]);
    expect(nameWords("getJobLog")).toEqual(["get", "job", "log"]);
  });
});
