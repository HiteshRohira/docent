import pytest
from docent_common.identity import current_user
from fastapi import HTTPException
from gateway.main import upstream_url


@pytest.mark.parametrize("path", ["", "/", "/abc-123", "/abc/file", "/abc/retry/"])
def test_plain_subpaths_are_forwarded(path):
    assert upstream_url("http://svc", "/documents", path) == f"http://svc/documents{path}"


@pytest.mark.parametrize(
    "path", ["/../internal/search", "/..", "/a/./b", "foo", "/a%2fb", "/a b", "/a?x=1"]
)
def test_path_traversal_is_rejected(path):
    with pytest.raises(HTTPException) as error:
        upstream_url("http://svc", "/documents", path)
    assert error.value.status_code == 404


async def test_internal_services_require_the_gateway_token():
    dependency = current_user("secret")
    with pytest.raises(HTTPException):
        await dependency(x_internal_token="wrong", x_user_id="u1", x_user_name="A")  # noqa: S106
    user = await dependency(x_internal_token="secret", x_user_id="u1", x_user_name="Zo%C3%AB")  # noqa: S106
    assert user.name == "Zoë"
